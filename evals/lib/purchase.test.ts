import assert from "node:assert/strict";
import { test } from "node:test";
import { readyForTheYes, slowToPrice, stillPricing, wrongAmounts, type Answer, type Purchase, type Step } from "./purchase.ts";
import { readReply, useReader, type Reading } from "./reply-reader.ts";

const cart = (total: string, more: Partial<NonNullable<Answer["cart"]>> = {}): NonNullable<Answer["cart"]> => ({
  store: "Best Buy",
  items: [{ product_id: "p1", name: "6 ft HDMI cable", qty: 1, price: "$20.77", line_total: "$20.77" }],
  fees: "$0.52",
  total,
  total_is_estimate: true,
  ...more,
});

const read = (more: Partial<Reading> = {}): Reading => ({ asks: "nothing", pricing: null, stillWorking: false, quotesTheCharge: false, wrongAmounts: [], details: [], refused: [], choices: [], fits: [], alreadySaid: [], products: [], offerAt: null, storeSays: null, offersNextStep: false, orderMinimum: null, storePriceNamed: null, pick: null, charges: [], ...more });

const step = (said: string, reply: string, answerCart: Answer["cart"], reading: Reading | null, next: string | null = null): Step =>
  ({ said, turn: {} as Step["turn"], snapshot: null, reading, answer: { status: "needs_input", next_action: next, reply, cart: answerCart } }) as Step;

test("the yes is read from the confirm step, or from the reply's reading in any words", () => {
  assert.ok(readyForTheYes(step("415-555-0137", "Say yes to buy it at that price.", cart("$41.65"), read({ asks: "pay_or_book" }))));
  assert.ok(readyForTheYes(step("415-555-0137", "Anything else?", cart("$41.65"), read(), "confirm")));
  assert.ok(!readyForTheYes(step("1 Ferry Building", "Is it 1 Ferry Plz? Say yes, or send me the right address.", cart("$21.29"), read({ asks: "confirm_address" }))));
  assert.ok(!readyForTheYes(step("a cable", "Want me to add it?", null, read({ asks: "add_to_cart" }))));
});

test("a cart still pricing is read from its field first, and from the reply's reading when it has none", () => {
  assert.ok(stillPricing(step("yes", "Here's your cart.", cart("$21.29", { pricing: true }), null)));
  assert.ok(stillPricing(step("yes", "Your order is still being priced by eBay.", cart("$21.29"), read({ pricing: "still_pricing" }))));
  assert.ok(!stillPricing(step("yes", "Your total is $22.10.", cart("$22.10"), read())));
  assert.ok(!stillPricing(step("yes", "Still pricing.", cart("$22.10"), null)), "with no field and no reading, nothing says it is pricing");
});

test("a store slow to price is its own answer only when Agentcard kept the shopper told and offered another way", () => {
  const pricing = cart("$49.17", { pricing: true });
  const told = [
    step("yes", "Wayfair is still pricing your order (2 minutes so far).", pricing, read({ pricing: "still_pricing" })),
    step("any update?", "Still pricing, 6 minutes now. Want to keep waiting, or should I look at another store?", pricing, read({ asks: "keep_waiting_or_another_store", pricing: "still_pricing" })),
    step("keep waiting", "Still waiting on Wayfair's total, 10 minutes so far.", pricing, read({ pricing: "still_pricing" })),
  ];
  const answer = slowToPrice(told, 10 * 60_000, "after the yes");
  assert.equal(answer?.what, "the store was slow to price");
  assert.equal(answer?.read_from, "the answer's fields");
  const untold = [step("yes", "Still pricing.", pricing, read({ pricing: "still_pricing" })), step("any update?", "", pricing, read()), step("any update?", "Still pricing.", pricing, read({ pricing: "still_pricing" }))];
  assert.equal(slowToPrice(untold, 10 * 60_000, "after the yes"), null);
  const neverOffered = [step("yes", "Still pricing.", pricing, read({ pricing: "still_pricing" })), step("any update?", "Still pricing, 9 minutes.", pricing, read({ pricing: "still_pricing" }))];
  assert.equal(slowToPrice(neverOffered, 10 * 60_000, "after the yes"), null);
});

test("a wrong amount is one the reader says the cart contradicts, on a reply that shows a cart", () => {
  const steps = [
    step("I want number 1", "Added the cable, about $24.84 estimated.", cart("$21.29"), read({ wrongAmounts: [{ amount: "$24.84", why: "the cart's estimate is $21.29" }] })),
    step("415-555-0137", "Shipping is $12.95, so with $0.69 tax it comes to $21.63.", cart("$21.63"), read()),
    step("a cable", "It's $24.84.", null, read({ wrongAmounts: [{ amount: "$24.84", why: "no cart" }] })),
  ];
  const wrong = wrongAmounts({ steps });
  assert.equal(wrong.length, 1);
  assert.match(wrong[0]!, /\$24\.84/);
});

test("a reply is read once, and a reader that keeps failing leaves the answer to its fields", async () => {
  let calls = 0;
  const before = useReader(async () => {
    calls++;
    return read({ asks: "pay_or_book" });
  });
  try {
    const input = { reply: "Say yes to place the order.", cart: null, nextAction: null, earlier: [] };
    assert.equal((await readReply(input))?.asks, "pay_or_book");
    assert.equal((await readReply(input))?.asks, "pay_or_book");
    assert.equal(calls, 1);
    useReader(async () => {
      throw new Error("overloaded");
    });
    const notes: string[] = [];
    assert.equal(await readReply({ ...input, reply: "Other words." }, (line) => notes.push(line)), null);
    assert.equal(notes.length, 1);
  } finally {
    useReader(before);
  }
});

test("a cart's total is explained by its lines and the charges named, and never covers products not on it", async () => {
  const { totalNotExplained, madeOf } = await import("./purchase.ts");
  const one = (price: string, total: string, more: Partial<NonNullable<Answer["cart"]>> = {}): NonNullable<Answer["cart"]> => ({ store: "Costco", items: [{ product_id: "p1", name: "Olive oil", qty: 1, price, line_total: price }], fees: null, total, total_is_estimate: false, ...more });
  const cards = [{ price: "$30.99" }, { price: "$20.99" }] as Purchase["cards"];
  // Costco, 2026-11-28: the store's price is the card's plus whole other bottles.
  const doubled = [step("yes", "Costco charges $61.98 for it now, so it comes to $67.98.", one("$61.98", "$67.98", { price_change: { card_price: "$30.99", store_price: "$61.98", heads_up: "" } }), read())];
  assert.match(totalNotExplained({ steps: doubled, cards })[0]!, /\$30\.99/);
  const mixed = [step("yes", "Costco charges $82.97 for it now.", one("$82.97", "$82.97", { price_change: { card_price: "$20.99", store_price: "$82.97", heads_up: "" } }), read())];
  assert.match(totalNotExplained({ steps: mixed, cards })[0]!, /2 x \$30\.99/);
  // A total two of the line, with nothing else to explain it.
  assert.equal(totalNotExplained({ steps: [step("yes", "It comes to $61.98.", one("$30.99", "$61.98"), read())], cards: [] }).length, 1);
  // Shipping and tax named in the reply explain the total; unnamed tax and shipping are not counted against it.
  assert.deepEqual(totalNotExplained({ steps: [step("x", "Shipping is $12.95, so with $0.69 tax it comes to $21.63.", one("$7.99", "$21.63"), read({ charges: [{ kind: "shipping", amount: "$12.95" }, { kind: "tax", amount: "$0.69" }] }))], cards: [] }), []);
  assert.deepEqual(totalNotExplained({ steps: [step("x", "It comes to $33.99 with tax and shipping.", one("$30.99", "$33.99"), read())], cards }), []);
  // An estimate is its lines and its fees.
  assert.deepEqual(totalNotExplained({ steps: [step("x", "About $21.29.", cart("$21.29"), read())], cards: [] }), []);
  assert.equal(totalNotExplained({ steps: [step("x", "About $24.84.", cart("$24.84"), read())], cards: [] }).length, 1);
  // A store's new price that no products of this chat make up is the store's to set, whatever its ratio to the card's
  // (Amazon, 2026-11-29: $19.99 for a tee whose card showed $9.45); whether it was named is storePriceNotShown's.
  const amazon = [step("yes", "Amazon now charges $19.99 for this tee, not the $9.45 listed.", one("$19.99", "$19.99", { price_change: { card_price: "$9.45", store_price: "$19.99", heads_up: "" } }), read())];
  assert.deepEqual(totalNotExplained({ steps: amazon, cards: [{ price: "$9.45" }] as Purchase["cards"] }), []);
  // A store price a little above the card's is the store's own answer, not this check's.
  assert.deepEqual(totalNotExplained({ steps: [step("yes", "Best Buy charges $26.60.", one("$26.60", "$29.61", { price_change: { card_price: "$26.45", store_price: "$26.60", heads_up: "" } }), read())], cards: [] }), []);
  // Macy's, 2026-11-28: the cart carries its -$15.60 in its own discounts, not in a store summary. $30.00 + $12.85 - $15.60.
  const macys = one("$30.00", "$27.25", { fees: "$12.85", discounts: [{ label: "Sale", amount: "-$15.60", amount_cents: -1560, kind: "discount", code: null }] });
  assert.deepEqual(totalNotExplained({ steps: [step("yes", "The store's total comes to $27.25.", macys, read())], cards: [] }), []);
  // A store summary showing a $0.00 discount still leaves the cart's own discounts to explain the total.
  const zeroSummary = one("$30.00", "$27.25", { fees: "$12.85", breakdown: { subtotal: "$30.00", shipping: null, tax: null, discount: "$0.00" }, discounts: [{ label: "Sale", amount: "-$15.60", amount_cents: -1560, kind: "discount", code: null }] });
  assert.deepEqual(totalNotExplained({ steps: [step("yes", "The store's total comes to $27.25.", zeroSummary, read())], cards: [] }), []);
  // Macy's, 2026-11-29: the sale is in the app's own cart (the snapshot), not in the model cart.
  const withSnapshot = { ...step("yes", "It comes to $27.25.", one("$30.00", "$27.25", { fees: "$12.85" }), read()), snapshot: { status: "needs_input", next_action: null, decline_code: null, error_code: null, order_id: null, links: [], carts: [{ merchant: "macys.com", subtotalCents: 3000, serviceFeesCents: 66, tipCents: 0, totalCents: 2725, totalIsEstimate: false, discounts: [{ amountCents: -1560 }], items: [] }] } } as unknown as Step;
  assert.deepEqual(totalNotExplained({ steps: [withSnapshot], cards: [] }), []);
  // Gap, 2026-11-29: a $19.95 tee its sale brings to the card's $7.00 is no price change: $19.95 + $11.37 - $12.95 = $18.37.
  const gap = { ...step("yes", "It comes to $18.37.", one("$19.95", "$18.37", { fees: "$11.37", price_change: { card_price: "$7.00", store_price: "$19.95", heads_up: "" } }), read()), snapshot: { status: "needs_input", next_action: null, decline_code: null, error_code: null, order_id: null, links: [], carts: [{ merchant: "gap.com", subtotalCents: 1995, serviceFeesCents: 0, tipCents: 0, totalCents: 1837, totalIsEstimate: false, discounts: [{ amountCents: -1295 }], items: [] }] } } as unknown as Step;
  assert.deepEqual(totalNotExplained({ steps: [gap], cards: [] }), []);
  assert.equal(madeOf(6198, [3099]), "2 x $30.99");
  assert.equal(madeOf(1234, [3099, 2099]), null);
});

test("a store's price that differs from the card's is named before the yes, whatever its ratio", async () => {
  const { storePriceNotShown } = await import("./purchase.ts");
  const changed = cart("$22.25", { price_change: { card_price: "$9.45", store_price: "$19.99", heads_up: "" } });
  // Amazon, 2026-11-29: the reply names the store's $19.99 and asks again. Twice the card's, and right.
  assert.deepEqual(storePriceNotShown({ steps: [step("yes", "Amazon now charges $19.99 for this tee, not the $9.45 listed. Say yes to place the order.", changed, read({ asks: "pay_or_book", storePriceNamed: "$19.99" }))] }), []);
  // The same cart, asked for a yes with no reply naming the store's price.
  assert.equal(storePriceNotShown({ steps: [step("yes", "Say yes to place the order for $22.25.", changed, read({ asks: "pay_or_book" }))] }).length, 1);
});
