/**
 * A store's own answer: the purchase stopped because of something only the store decides, and Agentcard said so.
 *
 * Six of them, the same at every store and every supplier:
 * - the product is out of stock;
 * - the store's price differs from the price on the card the shopper picked;
 * - a booking has no seats or no availability;
 * - the store needs the shopper's own account;
 * - the store needs the shopper's own account, and the evals have no test account there to sign in with (Agentcard
 *   signs in with the shopper's own saved account at a store that needs one, and an eval must never use a real one);
 * - the store was slow to price: it sent no total within the time the shopper waits, while Agentcard kept the shopper
 *   told how long it had been and offered to keep waiting or to try another store.
 *
 * None is a failure of Agentcard's, and none is a pass either: nothing got as far as a cart or a payment step. Each is
 * reported as its own kind of result (lib/outcome.ts), with what Agentcard said, so a person can still read it.
 *
 * Each is decided from the answer's fields where it has one for it: the code the purchase stopped with, the cart's
 * `price_change` and `pricing`, a card's `availability`, the sign-in step. Where an answer carries no field for it, the
 * reply's own words are read, and the result says so (`read_from`), because words are a weaker sign than a field. On
 * 2026-11-26 a store's "out of stock" after the shopper's yes came with no code at all.
 */

export type StoreAnswerKind =
  | "out of stock"
  | "the store's price differs from the card's"
  | "no seats or availability"
  | "the store needs an account"
  | "no test account at this store"
  | "the store was slow to price"
  | "the store's checkout is closed for now"
  | "the item is no longer available"
  | "the cart is under the store's order minimum";

export interface StoreAnswer {
  what: StoreAnswerKind;
  read_from: "the answer's fields" | "the reply's words";
  /** What Agentcard told the shopper, shortened. */
  said: string;
}

/** The part of one answer this file reads. */
export interface AnswerFacts {
  /** The code the purchase stopped with, or the error's code, as the app reads it. */
  code: string | null;
  reply: string;
  /** What the reply says the store answered, as its reading by a model has it (lib/reply-reader.ts), when there is one. */
  said?: "out_of_stock" | "price_differs" | "no_availability" | "checkout_closed" | "no_longer_available" | "order_minimum" | null;
  /** True when the reply offers the shopper a way on: the same item at another store, or a later time to try (its reading). */
  offersNextStep?: boolean;
  /** True for a flight, a room, a car, a table, a class, a ticket or an event: what runs out there is seats, not stock. */
  booking: boolean;
  /** True when the cart says the store charges another price than the card showed. */
  priceChanged?: boolean;
  /** The cards the answer showed, when the shopper could pick none of them. */
  cards?: { availability: string | null; price: string | null }[];
  /** True for a booking that costs nothing, whose cards show no price. */
  free?: boolean;
}

const short = (text: string, most = 300) => text.replace(/https?:\/\/\S+/g, "(a link)").replace(/\s+/g, " ").trim().slice(0, most);

/**
 * The codes a purchase stops with that are the store's own answer. Each rule names the fact and nothing wider: a code
 * such as `merchant_unavailable` says a supplier could not be reached, which is a failure, so "unavailable" alone is
 * never read as "no room".
 */
const SOLD_OUT_CODE = /(^|_)(sold_out|out_of_stock)($|_)|^items_unavailable$/;
const PRICE_CODE = /(^|_)price_(changed|change|mismatch|differs|rose|above_listed)($|_)|^max_price_exceeded$/;
const NO_ROOM_CODE = /^(no_availability|not_available|no_seats|no_listings|no_rooms|no_tables|fully_booked|sold_out|slot_unavailable|time_unavailable)$/;


/**
 * The store's own answer an answer gives, or null when it gives none. Read at the point a chat cannot go on: a stop
 * before the cart, a refusal after the yes, or a search whose cards the shopper cannot pick.
 */
export function storeAnswerOf(facts: AnswerFacts): StoreAnswer | null {
  const code = (facts.code ?? "").toLowerCase();
  const said = short(facts.reply);
  const fromFields = (what: StoreAnswerKind): StoreAnswer => ({ what, read_from: "the answer's fields", said });
  const fromWords = (what: StoreAnswerKind): StoreAnswer => ({ what, read_from: "the reply's words", said });

  // A store that closed its checkout for now, or an item the store or its supplier says can no longer be bought, is the
  // store's own answer when Agentcard says so plainly and offers the shopper a way on: the same item at another store, or
  // a later time. The stop code comes first; without one, the reply's reading says it. A closure Agentcard leaves the
  // shopper stuck at, with nothing offered, stays a failure.
  const closedOrGone = closedOrGoneOf(facts);
  if (closedOrGone) return closedOrGone;
  // A booking's search that found nothing bookable in the dates asked says so in its code, `no_availability`, which is
  // read before anything else: the code is the surest sign there is.
  if (facts.booking && noRoomByCode(facts.code)) return fromFields("no seats or availability");
  if (facts.priceChanged || PRICE_CODE.test(code)) return fromFields("the store's price differs from the card's");
  if (!facts.booking && SOLD_OUT_CODE.test(code)) return fromFields("out of stock");
  // A booking's cards, when every one of them says it has no room, or shows no price to book it at.
  const cards = facts.cards ?? [];
  if (facts.booking && cards.length > 0 && cards.every((card) => card.availability === "unavailable" || (!facts.free && card.price === null))) return fromFields("no seats or availability");

  // With no field for it, the reply's reading by a model says what the store answered, never a list of words.
  if (facts.booking && facts.said === "no_availability") return fromWords("no seats or availability");
  if (!facts.booking && facts.said === "out_of_stock") return fromWords("out of stock");
  if (facts.said === "price_differs") return fromWords("the store's price differs from the card's");
  return null;
}

/** The stop codes that say a store has closed its online checkout for now (#18111 adds `checkout_closed`). */
const CLOSED_CODE = /^(checkout_closed|store_closed)$/;

/**
 * The stop codes that are Agentcard's own reading of a store's page, never the store's word: it did not find the product
 * there, or ended up off the product's page. A reply that then says the item is "no longer" on the store is Agentcard's
 * reading too, so it is never the store's own answer (2026-11-28, McMaster-Carr: "no longer shows … on its page").
 */
const OWN_READING_CODE = /^(product_not_found|off_product_page)$/;

/**
 * The store's own answer "closed for now", "no longer available" or "under the store's order minimum", or null. Read from the stop code first, then from the
 * reply's reading. A way on must be offered, as the reply's reading says; with no reading, a closed code alone counts.
 */
export function closedOrGoneOf(facts: Pick<AnswerFacts, "code" | "reply" | "said" | "offersNextStep">): StoreAnswer | null {
  const said = short(facts.reply);
  const wayOn = facts.offersNextStep;
  if (CLOSED_CODE.test((facts.code ?? "").toLowerCase()) && wayOn !== false) return { what: "the store's checkout is closed for now", read_from: "the answer's fields", said };
  if (facts.said === "checkout_closed" && wayOn) return { what: "the store's checkout is closed for now", read_from: "the reply's words", said };
  if (facts.said === "no_longer_available" && wayOn && !OWN_READING_CODE.test((facts.code ?? "").toLowerCase())) return { what: "the item is no longer available", read_from: "the reply's words", said };
  // A cart under the store's own order minimum (Target ships some $1.49 items only in orders of $35 or more, #18379):
  // the store's answer once Agentcard says so and offers a way on, such as adding more from the store or another store.
  if (/^order_minimum$/.test((facts.code ?? "").toLowerCase()) && wayOn !== false) return { what: "the cart is under the store's order minimum", read_from: "the answer's fields", said };
  if (facts.said === "order_minimum" && wayOn) return { what: "the cart is under the store's order minimum", read_from: "the reply's words", said };
  return null;
}

/** True when a booking's code says nothing can be booked: `no_availability`, `fully_booked` and the like. */
export function noRoomByCode(code: string | null): boolean {
  return NO_ROOM_CODE.test((code ?? "").toLowerCase());
}

/**
 * The steps and links that hand the shopper to their own account at a store: the sign-in page of round 1
 * (`store_login`), and the page where the shopper gives Agentcard their account at that store, which Agentcard then
 * signs in with by itself.
 */
const ACCOUNT_STEP = /^store_(login|account|sign_?in|credentials)$/;

/** True when a code or a step says the store wants the shopper's own account before it goes on. */
export function needsAccount(facts: { code: string | null; nextAction: string | null; links: readonly string[] }): boolean {
  return ACCOUNT_STEP.test(facts.nextAction ?? "") || facts.links.some((link) => ACCOUNT_STEP.test(link)) || /account_required|sign_in_required|login_required|store_login|store_account/.test((facts.code ?? "").toLowerCase());
}

/**
 * True when a reply asks the shopper to type the password of their store account into the chat. Agentcard takes a
 * password only on its own page, never in the chat, where it would be kept as words. A code the store sends the shopper
 * may be asked for in the chat.
 */
export function asksPasswordInChat(reply: string): boolean {
  return reply.split(/(?<=[.?!])\s+|\n+/).some((sentence) => /\bpassword\b/i.test(sentence) && /\b(send|type|tell|give|reply|share|paste|enter)\b[^.?!]{0,40}\b(me|here|in (the|this) chat|below)\b|\bwhat(?:'s| is) your password\b/i.test(sentence) && !/\b(never|don't|do not|won't|will not)\b[^.?!]{0,30}\bpassword\b|\bon (the|this|our) (page|link)\b|\bthrough (the|this) link\b/i.test(sentence));
}

/** The amounts of money a text quotes, in cents, in the order it quotes them. */
export function amountsIn(text: string): number[] {
  return [...text.replace(/,(?=\d{3})/g, "").matchAll(/\$\s?(\d+(?:\.\d{1,2})?)/g)].map((found) => Math.round(Number(found[1]) * 100));
}
