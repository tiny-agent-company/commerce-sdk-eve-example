import { AgentcardClient } from "@agent-cards/commerce-sdk";
import { foldSearchReading, type Reading, type RunScore } from "./reader-score.ts";

/**
 * The search reader's golden set and the scores of earlier runs, both kept in Braintrust and never in this repository: the
 * golden asks come from real shoppers, with personal details removed. The Agentcard monorepo copies them from its labels
 * table into PROJECT / GOLDEN_SET (scripts/golden-labels/copy-to-braintrust.sh), and each run of the reader eval appends
 * its score to PROJECT / SCORES, which the next run compares with.
 */
export const PROJECT = "Buy evals";
export const GOLDEN_SET = "Reader golden set";
export const SCORES = "Reader scores";

export interface GoldenAsk {
  id: string;
  ask: string;
  label: Reading;
}

/** Loads every golden ask. Never throws: without a key or when Braintrust cannot be reached, it returns none and says why. */
export async function loadGoldenSet(): Promise<{ asks: GoldenAsk[]; why?: string }> {
  if (!process.env.BRAINTRUST_API_KEY) return { asks: [], why: "BRAINTRUST_API_KEY is not set, so the golden set cannot be loaded" };
  try {
    const { initDataset } = await import("braintrust");
    const asks: GoldenAsk[] = [];
    for await (const row of initDataset({ project: PROJECT, dataset: GOLDEN_SET }) as AsyncIterable<{ id: string; input?: { ask?: unknown }; expected?: unknown }>) {
      if (typeof row.input?.ask === "string" && row.expected && typeof row.expected === "object") asks.push({ id: row.id, ask: row.input.ask, label: row.expected as Reading });
    }
    // In the labels' own order, so a run's set and its hash never depend on the order Braintrust answered in.
    asks.sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id));
    return { asks, why: asks.length === 0 ? `the Braintrust dataset "${GOLDEN_SET}" has no rows yet` : undefined };
  } catch (error) {
    return { asks: [], why: `the Braintrust dataset "${GOLDEN_SET}" could not be read: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** The newest earlier run's score of the same golden set, or null when there is none to compare with. */
export async function lastScore(set: string): Promise<RunScore | null> {
  if (!process.env.BRAINTRUST_API_KEY) return null;
  const { initDataset } = await import("braintrust");
  let newest: { at: string; score: RunScore } | null = null;
  for await (const row of initDataset({ project: PROJECT, dataset: SCORES }) as AsyncIterable<{ metadata?: { at?: unknown; score?: RunScore } }>) {
    const at = row.metadata?.at;
    const score = row.metadata?.score;
    if (typeof at === "string" && score?.set === set && (!newest || at > newest.at)) newest = { at, score };
  }
  return newest?.score ?? null;
}

/** Appends this run's score, so the next run compares with it. */
export async function saveScore(score: RunScore, at: string): Promise<void> {
  if (!process.env.BRAINTRUST_API_KEY) return;
  const braintrust = await import("braintrust");
  const dataset = braintrust.initDataset({ project: PROJECT, dataset: SCORES });
  dataset.insert({ id: at, input: { set: score.set }, metadata: { at, score } });
  await dataset.flush();
}

/** Why Agentcard would not read an ask for this client, when it refused; the eval skips with it. */
export class ReaderRefused extends Error {}

/**
 * The search reader of Agentcard's backend on one ask (POST /buy/v1/evals/read-ask), folded into the labels' shape. It
 * answers only the internal test company's sandbox client. A reading still out when the route's own limit ends comes back
 * unread, and is tried once more.
 */
export function searchReader(client = new AgentcardClient({ clientId: process.env.AGENTCARD_CLIENT_ID ?? "", clientSecret: process.env.AGENTCARD_CLIENT_SECRET ?? "" })) {
  return async (ask: string, signal?: AbortSignal): Promise<Reading | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      let res: Response;
      try {
        res = await fetch(`${client.baseUrl}/buy/v1/evals/read-ask`, {
          method: "POST",
          headers: { authorization: `Bearer ${await client.bearer()}`, "content-type": "application/json" },
          body: JSON.stringify({ message: ask }),
          signal,
        });
      } catch (error) {
        // A dropped connection is tried once more like an unread answer; the eval's own timeout still ends the run.
        if (signal?.aborted) throw error;
        continue;
      }
      if (res.status === 403) throw new ReaderRefused("Agentcard reads asks here only for the internal test company's sandbox client, and AGENTCARD_CLIENT_ID is another");
      if (!res.ok) continue;
      const answer = (await res.json()) as { status?: string; reading?: unknown };
      const folded = answer.status === "read" ? foldSearchReading(answer.reading) : null;
      if (folded) return folded;
    }
    return null;
  };
}
