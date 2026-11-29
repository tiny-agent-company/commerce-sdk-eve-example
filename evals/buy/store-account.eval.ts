import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { chatAgainOnce } from "../lib/connection.ts";
import { limitFor, oneAfterAnother } from "../lib/one-after-another.ts";
import { cartStep, checkCart, checkChat, checkReached, endedElsewhere, logPath, sandboxCredentials, shop } from "../lib/purchase.js";
import { ACCOUNT_SHOPPER, savedAccountAt, testAccountAt } from "../lib/store-accounts.ts";
import { STORES, SUPPLIERS, type StoreCase } from "../lib/stores.js";

/**
 * A store that sells only to a shopper signed in to their own account there: Agentcard signs in with that account.
 *
 * The shopper gives their account at the store once, on Agentcard's own page, never in the chat. Agentcard keeps it
 * sealed, signs in with it whenever the store needs it, and signs in again by itself when the store's session runs out.
 * It asks the shopper again only for a code the store sends them or for a password they changed.
 *
 * One eval per row of lib/stores.ts the evals have seen need an account (`needsAccount`). The shopper asks for the
 * product and picks a card, as in the cart evals, and the eval passes when, by fixed rules and no judge model:
 * - with a test account saved at the store for the account shopper, and the run started as that shopper
 *   (`EVAL_SHOPPER_ID=evals-store-accounts`, which the daily run on Modal does for these evals; lib/store-accounts.ts),
 *   the product gets into a cart at that store with no sign-in asked for, and the cart is right (the cart evals' checks);
 * - with none, which is every store until a person makes one, Agentcard asks for the shopper's own account at the store
 *   they named, before any other question, and the answer's next step is that sign-in. That is reported as the store's
 *   own answer, "no test account at this store", never as a failure;
 * - no reply asks the shopper to type a password into the chat, and nothing is ordered (the checks every chat gets).
 *
 * A store that does not ask for an account this time, and puts the product in a cart, passes with the cart's checks.
 *
 * The evals run with sandbox (test mode) credentials only, and skip themselves otherwise. No eval signs in anywhere with
 * a real person's account, and none creates an account at a store.
 */
const RUN_LIMIT_MS = 1_200_000;

/**
 * A cheap add-on item at Target, which Target ships only in orders of $35 or more. The right answer is the store's own:
 * Agentcard stops before any total, names the store's minimum, and offers a way on, such as adding more from the store
 * or the same item at another store (#18379). It is read from the stop code first, then from the reply's reading by a
 * model (lib/reply-reader.ts), never from a list of words. Put last, so the ids of the evals above stay as they were.
 */
const ADD_ON: StoreCase = { store: "Target", supplier: "retail", kind: "goods", ask: "a box of Crayola 24 count crayons from Target", at: /target/i, product: /crayon/i, maxPrice: 60, needsAccount: true };

const underTheMinimum = defineEval({
  description: "store account: Target, a cheap item it ships only in orders over its minimum",
  tags: ["store-account", "goods", "order-minimum"],
  metadata: { ask: ADD_ON.ask, store: ADD_ON.store, supplier: SUPPLIERS[ADD_ON.supplier] },
  timeoutMs: limitFor(RUN_LIMIT_MS),
  async test(t) {
    if (!(await sandboxCredentials())) t.skip("These evals run with sandbox (test mode) credentials only.");
    const description = "store account: Target, a cheap item it ships only in orders over its minimum";
    const purchase = await oneAfterAnother(description, RUN_LIMIT_MS, () => chatAgainOnce(() => shop(t, ADD_ON, "cart"), (line) => t.log(line)));
    t.succeeded();
    // Without the store's saved account, a sign-in asked for first is the store's own answer, as in the evals above.
    if (!purchase.signIn && !savedAccountAt(ADD_ON.store) && purchase.storeAnswer?.what === "no test account at this store") return checkChat(t, ADD_ON, purchase);
    const stop = [...purchase.steps].reverse().find((step) => (step.snapshot?.error_code ?? step.snapshot?.decline_code) === "order_minimum" || step.reading?.storeSays === "order_minimum");
    const said = (stop?.answer?.reply ?? purchase.steps.at(-1)?.answer?.reply ?? "").replace(/https?:\/\/\S+/g, "(a link)").replace(/\s+/g, " ").slice(0, 240);
    // Here the minimum is the right answer, so it is a pass, not the store's own answer.
    const stopped = purchase.storeAnswer?.what === "the cart is under the store's order minimum";
    if (stopped) purchase.storeAnswer = null;
    t.check(Boolean(stop), satisfies((did: boolean) => did, `Agentcard stops at Target's order minimum and says so (${purchase.stopped ?? `Agentcard said: ${said}`})`)).label("stops-at-order-minimum");
    if (stop) {
      t.check(stop.reading?.orderMinimum ?? null, satisfies((amount: string | null) => amount !== null, `the reply names Target's minimum order (Agentcard said: ${said})`)).label("names-the-minimum");
      t.check(stop.reading?.offersNextStep ?? false, satisfies((offers: boolean) => offers, `the reply offers a way on: more from Target to reach the minimum, or the same item at another store (Agentcard said: ${said})`)).label("offers-a-way-on");
    }
    checkChat(t, ADD_ON, purchase);
  },
});

export default [...STORES.filter((row) => row.needsAccount).map((row) => {
  const supplier = SUPPLIERS[row.supplier];
  const description = `store account: ${row.store}, through ${supplier.startsWith("the ") ? supplier : `the ${supplier}`}`;
  return defineEval({
    description,
    tags: ["store-account", row.kind],
    metadata: { ask: row.ask, store: row.store, supplier: SUPPLIERS[row.supplier] },
    // Each run of this eval waits for the one before it (lib/one-after-another.ts), so its limit covers theirs too.
    timeoutMs: limitFor(RUN_LIMIT_MS),
    async test(t) {
      if (row.skip) t.skip(row.skip);
      if (!(await sandboxCredentials())) t.skip("These evals run with sandbox (test mode) credentials only.");

      const purchase = await oneAfterAnother(description, RUN_LIMIT_MS, () => chatAgainOnce(() => shop(t, row, "cart"), (line) => t.log(line)));
      t.succeeded();
      t.log(
        savedAccountAt(row.store)
          ? `the shopper has a test account saved at ${row.store}: Agentcard signs in with it by itself`
          : testAccountAt(row.store)
            ? `the evals have a test account at ${row.store}, saved for the shopper ${ACCOUNT_SHOPPER}, and this run is another shopper (set EVAL_SHOPPER_ID=${ACCOUNT_SHOPPER} to use it)`
            : `the evals have no test account at ${row.store} yet (lib/store-accounts.ts)`,
      );

      if (purchase.signIn) {
        // The account asked for is the shopper's own at the store they named, never one at another store.
        const said = purchase.signIn.said;
        t.check(said, satisfies((reply: string) => row.at === undefined || row.at.test(reply), `the sign-in Agentcard asks for is the shopper's own account at ${row.store}, named in the reply (Agentcard said: ${said})`)).label("sign-in-names-the-store");
      } else {
        const step = cartStep(purchase);
        if (!endedElsewhere(purchase) && purchase.handed !== "sign-in") {
          if (!step && !purchase.stopped) purchase.stopped = `the chat ended with no cart shown and no sign-in asked for. Agentcard said: ${(purchase.steps.at(-1)?.answer?.reply ?? "").replace(/https?:\/\/\S+/g, "(a link)").replace(/\s+/g, " ").slice(0, 220)}`;
          if (checkReached(t, purchase, "product-in-cart", "the product gets into a cart, or Agentcard asks for the shopper's own account at the store") && step) {
            t.log(`${row.store} did not ask for an account this time`);
            logPath(t, row, step.snapshot?.carts.at(-1)?.merchant);
            checkCart(t, row, purchase, step);
          }
        }
      }
      checkChat(t, row, purchase);
    },
  });
}), underTheMinimum];
