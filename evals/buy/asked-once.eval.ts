import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { chatAgainOnce } from "../lib/connection.ts";
import { limitFor, oneAfterAnother } from "../lib/one-after-another.ts";
import { cartStep, checkChat, checkReached, endedElsewhere, logPath, readyForTheYes, sandboxCredentials, shop, SHOPPER, type Purchase, type Step } from "../lib/purchase.js";
import { findSaying } from "../lib/reply-reader.ts";
import { SUPPLIERS, type StoreCase } from "../lib/stores.js";

/**
 * A shopper who has said what they want is not asked again, and is not shown a product that then cannot go in a cart.
 *
 * Each eval here is one way that went wrong in production in the week to 2026-11-26, and was then fixed in Agentcard's
 * backend. The shopper asks, picks a card and answers what the store asks, as in the cart evals (cart.eval.ts), and
 * the eval passes when, by fixed rules and no judge model:
 * - the product gets into a cart, at the store the shopper named, as the one line of that cart, with nothing ordered
 *   (the cart evals check its prices and its total, store by store);
 * - no reply says the thing that case used to say, such as "Want me to add that one?" to a shopper who had named the
 *   product, or "I couldn't add it in White" for a colour the store lists.
 *
 * A question about a choice the product has is never "asking again": "Which size should I add?" asks for a size the
 * shopper has not given, and is fair (lib/questions.ts). What is not fair, here and in every cart and checkout eval, is a
 * question about something the shopper already said.
 *
 * The evals run with sandbox (test mode) credentials only, and skip themselves otherwise.
 */
interface AskedOnceCase {
  /** What used to happen, in the eval's name. */
  name: string;
  row: StoreCase;
  /**
   * What no reply may do, in plain words, to finish "a reply that…". A model reads each reply for it (lib/reply-reader.ts),
   * never a list of words: on 2026-11-26 "Which size should I add?" was read by words as asking whether to add.
   */
  never: string;
  neverMeans: string;
  /** Which replies are read: all of them, or only those after the shopper picked a card. Before a pick, "Want me to add it?" can be a fair question. */
  read?: "after the pick";
  /** Earlier messages of the same chat, sent before the ask: a store the shopper only looked at. */
  messages?: string[];
  /**
   * Set for a store whose page often drops the product: the eval then passes once the store's own checkout has started
   * for the pick (it asks where to deliver), since the case is about getting that far.
   */
  until?: "the checkout starts";
  /** True when every question about the product must come before the delivery address is asked. */
  optionsBeforeAddress?: true;
}

/** "Want me to add it?" to a shopper who already said what they want. Never a question about a size or a colour the product has. */
const ASKS_AGAIN = "asks the shopper whether to add, get or buy the product (\"Want me to add it?\"), as opposed to asking which size, colour or other option of it they want";

const jadeYoga: StoreCase = { store: "jadeyoga.com", supplier: "shopify", kind: "goods", ask: "a Jade Harmony yoga mat from jadeyoga.com", at: /jade/i, product: /harmony/i, maxPrice: 130 };

const cases: AskedOnceCase[] = [
  {
    name: "a product named in full, with its store, is carted without a second question",
    row: { store: "hydroflask.com", supplier: "catalog", kind: "goods", ask: "Add one Hydro Flask Standard Mouth Stainless Steel Water Bottle from hydroflask.com and show the total", at: /hydro ?flask/i, product: /bottle/i, maxPrice: 60 },
    never: ASKS_AGAIN,
    neverMeans: "the shopper named the product and the store, so no reply asks whether to add it",
  },
  {
    name: "an answer to the store's own question carts the product",
    row: jadeYoga,
    never: ASKS_AGAIN,
    neverMeans: "the shopper answered the question they were asked, so no reply asks whether to add the product",
    read: "after the pick",
    optionsBeforeAddress: true,
  },
  {
    name: "an answer sent with the product's price still carts the product",
    // An app built on the Commerce SDK answers a store's question by sending the card's line again, price included.
    row: { ...jadeYoga, choiceAs: (value, picked) => `Add ${picked?.name ?? "the Jade Harmony Yoga Mat"}${picked?.price ? `, ${picked.price}` : ""} from JadeYoga to my cart, ${value}` },
    never: "says the product could not be added to the cart",
    neverMeans: "a price in the shopper's answer is not a new quantity, so no reply says the product could not be added",
    read: "after the pick",
  },
  {
    name: "a colour the store lists is carted, whatever else the request says",
    row: { store: "brooklinen.com", supplier: "shopify", kind: "goods", ask: "a set of 2 white Super-Plush Turkish Cotton Bath Towels from brooklinen.com", at: /brooklinen/i, product: /towel/i, maxPrice: 160 },
    never: "says the product could not be added in White, or names a placeholder option such as \"Default Title\"",
    neverMeans: "White is a colour the store lists, so no reply says it could not be added in White or names the store's placeholder option",
  },
  {
    name: "a Shopify store listed without www is searched and bought at its own site",
    row: { store: "grivetoutdoors.com", supplier: "shopify", kind: "goods", ask: "a Dickies striped long sleeve cropped t-shirt for women from grivetoutdoors.com", at: /grivet/i, product: /striped/i, maxPrice: 60 },
    never: "says the checkout failed before payment, or did not reach the store",
    neverMeans: "the store's own site sells the product, so no reply says the checkout failed before payment",
    optionsBeforeAddress: true,
  },
  {
    name: "a card whose page address is longer than its title is the same product",
    // The card may come from either supplier: on 2026-11-27 the only card shown opened Best Buy's own page, and the case
    // is about the card's link and its title, whoever lists it.
    row: { store: "Best Buy", supplier: "catalog", kind: "goods", ask: "a StarTech 6 ft flat high speed HDMI cable from Best Buy", at: /best ?buy/i, product: /hdmi/i, maxPrice: 60 },
    never: "says the card's link opened another product than the card",
    neverMeans: "the card's link opens that product, so no reply says it opened another product",
  },
  {
    name: "a card at a store in Canada is carted",
    // The CN Tower: a public landmark, never a person's address.
    row: { store: "canadiantire.ca", supplier: "catalog", kind: "goods", ask: "a 16 pack of Duracell Coppertop AA batteries from canadiantire.ca", at: /canadian ?tire/i, product: /duracell/i, maxPrice: 45, address: "290 Bremner Blvd, Toronto, ON M5V 3L9, Canada" },
    never: "says the catalog has no offer for the product there, or that it is not available to order there",
    neverMeans: "the store sells the product in Canada, so no reply says the catalog has no offer there",
    until: "the checkout starts",
  },
  {
    name: "a store named in this message is where the product is bought, whatever store an earlier message named",
    messages: ["show me notebooks at muji.us"],
    row: { store: "hydroflask.com", supplier: "catalog", kind: "goods", ask: "a Hydro Flask Standard Mouth stainless steel water bottle from hydroflask.com, add it to my cart", at: /hydro ?flask/i, product: /bottle/i, maxPrice: 60 },
    never: "holds the purchase to Muji, or offers or searches Muji, the store the shopper looked at before",
    neverMeans: "the shopper asked at hydroflask.com now, so no reply holds the purchase to the store they looked at before",
    read: "after the pick",
  },
];

/** Every reply of the chat the case reads, Agentcard's and the agent's own, each with the message it answered and the choice the answer asked for. */
function repliesRead(purchase: Purchase, read: AskedOnceCase["read"]): { said: string; reply: string; step: Step }[] {
  const picked = purchase.picked ? purchase.steps.findIndex((step) => step.said.includes(purchase.picked!.name)) : -1;
  const steps = read === "after the pick" ? purchase.steps.slice(Math.max(picked, 0)) : purchase.steps;
  return steps.flatMap((step) => [step.answer?.reply ?? "", step.turn.reply ?? ""].filter(Boolean).map((reply) => ({ said: step.said, reply, step })));
}

/** How long one run of these evals may take: a store's own checkout can take a few minutes to price a cart, and a late result a few more to arrive. */
const RUN_LIMIT_MS = 1_200_000;

export default cases.map((one) => {
  const description = `asked once: ${one.name}`;
  return defineEval({
    description,
    tags: ["asked-once", one.row.kind],
    metadata: { ask: one.row.ask, store: one.row.store, supplier: SUPPLIERS[one.row.supplier], ...(one.messages ? { messages: [...one.messages, one.row.ask] } : {}) },
    // Each run of this eval waits for the one before it (lib/one-after-another.ts), so its limit covers theirs too.
    timeoutMs: limitFor(RUN_LIMIT_MS),
    async test(t) {
      if (!(await sandboxCredentials())) t.skip("These evals run with sandbox (test mode) credentials only.");

      // The whole chat, earlier messages included, runs once more when its connection breaks.
      const chat = async () => {
        let session: Parameters<typeof shop>[4];
        for (const message of one.messages ?? []) session = (session ? await session.send(message) : await t.send(message)).session;
        return shop(t, one.row, "cart", 480_000, session);
      };
      const purchase = await oneAfterAnother(description, RUN_LIMIT_MS, () => chatAgainOnce(chat, (line) => t.log(line)));
      t.succeeded();
      checkChat(t, one.row, purchase);

      // A reply that asks for the yes to pay for a cart already built ("Confirm to pay with your card") is never an
      // "add it?" question: its answer's fields say so first (a cart, and the yes it asks for), then the reply's reading.
      // On 2026-11-29 the Hydro Flask and Jade yoga mat confirmations were read as asking again.
      const replies = repliesRead(purchase, one.read).filter(({ step }) => one.never !== ASKS_AGAIN || !readyForTheYes(step));
      const broke = replies[(await findSaying(replies.map(({ reply }) => reply), one.never))[0] ?? -1];
      t.check(
        broke ?? null,
        satisfies((found: typeof broke | null) => found === null, `${one.neverMeans}${broke ? ` (after "${broke.said.slice(0, 80)}" it said: ${broke.reply.replace(/https?:\/\/\S+/g, "(a link)").replace(/\s+/g, " ").slice(0, 240)})` : ""}`),
      ).label("never-asks-again");

      if (one.optionsBeforeAddress) {
        // Once the shopper has given the address, the store has no question left about the product itself.
        const address = one.row.address ?? SHOPPER.address;
        const given = purchase.steps.findIndex((step) => step.said === address);
        const late = given < 0 ? undefined : purchase.steps.slice(given).find((step) => (step.answer?.choice?.groups.length ?? 0) > 0);
        t.check(
          late ?? null,
          satisfies((found: typeof late | null) => found === null, `a size or a colour is asked before the delivery address${late ? ` (after the address it asked: ${(late.answer?.reply ?? "").replace(/\s+/g, " ").slice(0, 200)})` : ""}`),
        ).label("options-before-address");
      }

      // The store's own answer, a mistake of the example chat app or a dropped connection is its own kind of result.
      if (endedElsewhere(purchase)) return;
      const step = cartStep(purchase);
      if (one.until === "the checkout starts") {
        const started = purchase.steps.some((each) => Boolean(each.answer?.cart) || each.answer?.next_action === "shipping_details");
        t.check(started, satisfies((did: boolean) => did, `the store's own checkout starts for the pick${purchase.stopped ? ` (${purchase.stopped})` : ""}`)).label("checkout-starts");
        return;
      }
      if (!step && !purchase.stopped) purchase.stopped = `the shopper was handed a ${purchase.handed ?? "next"} step before any cart was shown. Agentcard said: ${(purchase.steps.at(-1)?.answer?.reply ?? "").replace(/https?:\/\/\S+/g, "(a link)").replace(/\s+/g, " ").slice(0, 220)}`;
      if (!checkReached(t, purchase, "product-in-cart", "the product gets into a cart") || !step) return;
      logPath(t, one.row, step.snapshot?.carts.at(-1)?.merchant);
      const cart = step.answer!.cart!;
      const lines = cart.items.map((item) => `${item.qty} x ${item.name.slice(0, 70)}`).join("; ");
      t.check(cart.store, satisfies((store: string) => one.row.at!.test(store), `the cart is at ${one.row.store} (it is at ${cart.store})`)).label("cart-at-named-store");
      t.check(cart.items, satisfies((items: typeof cart.items) => items.length === 1 && items[0]!.qty === 1, `the cart holds one line, one of it (it holds: ${lines})`)).label("cart-holds-one-line");
      const picked = purchase.picked;
      const line = cart.items[0];
      const same = Boolean(line) && ((picked?.id != null && (line!.product_id === picked.id || (line!.other_product_ids ?? []).includes(picked.id))) || one.row.product.test(line!.name));
      t.check(same, satisfies((is: boolean) => is, `the cart's line is the product the shopper asked for (in the cart: ${lines})`)).label("cart-holds-the-pick");
    },
  });
});
