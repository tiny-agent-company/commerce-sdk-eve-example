import { defineEval } from "eve/evals";
import { COMPARED, comparedRight, DROP_POINTS, isProductAsk, NAMES, points, runScoreOf, score, setOf, type Reading } from "../lib/reader-score.ts";
import { lastScore, loadGoldenSet, ReaderRefused, saveScore, searchReader } from "../lib/reader-golden.ts";

/**
 * The search reader on the golden set: every golden ask is read by Agentcard's search reader, the step that reads each
 * shopper message before a search, and the reading is scored field by field against its label (lib/reader-score.ts):
 * exact, intent, items, product, brand, store, count, details and price limit, for the asks about products and for all of
 * them. It moved here from the nightly ask labels job in the Agentcard monorepo, with the same scoring.
 *
 * The golden asks are real shoppers' words with personal details removed, so they are loaded from the private Braintrust
 * dataset "Reader golden set" each run and never written here (lib/reader-golden.ts). The eval's row in Braintrust and its
 * Slack message carry the shares and the label ids of the asks a field missed, never an ask.
 *
 * Each field's share is a score. A field fails the eval when it falls more than DROP_POINTS below the last run of the same
 * golden set, read from the Braintrust dataset "Reader scores", which each run appends to. A run with no earlier run of
 * the same set, the first one or the one after a label changed, records the shares and fails nothing. An ask the reader
 * could not read after its retry fails the eval, since no share means anything then.
 */
const READS_AT_ONCE = 6;

export default defineEval({
  description: "search reader on the golden set",
  tags: ["reader"],
  // The whole set is read in one eval, a few asks at a time.
  timeoutMs: 900_000,
  metadata: { messages: [] },
  async test(t) {
    const { asks, why } = await loadGoldenSet();
    if (asks.length === 0) return t.skip(why ?? "the golden set is empty");
    const read = searchReader();
    const readings: Array<{ reading: Reading | null; ms: number }> = new Array(asks.length);
    let next = 0;
    try {
      await Promise.all(
        Array.from({ length: READS_AT_ONCE }, async () => {
          while (next < asks.length) {
            const at = next++;
            const started = Date.now();
            const reading = await read(asks[at]!.ask, t.abortSignal);
            readings[at] = { reading, ms: Date.now() - started };
          }
        }),
      );
    } catch (error) {
      if (error instanceof ReaderRefused) return t.skip(error.message);
      throw error;
    }

    const set = setOf(asks);
    const scored = { ...score(asks, readings), set };
    const today = runScoreOf(scored);
    const before = await lastScore(set);
    // The label ids each field missed, by scope: what a reader of the row opens in the golden set. Never the ask itself.
    const missed = (scope: "products" | "all", field: (typeof COMPARED)[number]) =>
      asks.flatMap((golden, at) => {
        const reading = readings[at]?.reading;
        if (!reading || (scope === "products" && !isProductAsk(golden.label))) return [];
        return comparedRight(golden.label, reading)[field] ? [] : [golden.id];
      });

    t.score({ score: scored.missed === 0 ? 1 : 0, message: scored.missed === 0 ? `Every one of the ${asks.length} golden asks was read.` : `${scored.missed} of ${asks.length} golden asks got no reading after a retry, so no share is scored.` })
      .label("every ask read")
      .gate(1);
    if (scored.missed > 0) return;

    for (const scope of ["products", "all"] as const) {
      for (const field of COMPARED) {
        const share = points(today[scope], field) / 100;
        const was = before ? points(before[scope], field) / 100 : null;
        const message = `${NAMES[field]} on ${scope === "products" ? "product asks" : "all asks"}: ${Math.round(share * 100)}% of ${today[scope].of}${was === null ? ", no earlier run of this golden set to compare with" : `, ${Math.round(was * 100)}% on the last run`}`;
        const handle = t.score({ score: share, message, metadata: { right: today[scope].right[field], of: today[scope].of, missed_label_ids: missed(scope, field) } }).label(`reader ${scope}: ${NAMES[field].toLowerCase()}`);
        // A fall of more than DROP_POINTS fails the eval; the same rule the nightly job alarmed on.
        if (was !== null) handle.gate(Math.max(0, was - DROP_POINTS / 100 - 1e-9));
      }
    }
    t.log(`reader timing: p50 ${scored.p50Ms ?? "-"} ms, p90 ${scored.p90Ms ?? "-"} ms, golden set ${set}`);
    await saveScore(today, new Date().toISOString());
  },
});
