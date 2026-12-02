/**
 * The search reader's score on the golden set, field by field: the scoring the nightly ask labels job in the Agentcard
 * monorepo used (apps/ask-labels/src/readers.ts, SCORING 2026-12-02.2), moved here with the reader eval
 * (evals/buy/reader.eval.ts). It holds no shopper text: the golden asks and labels are read from Braintrust.
 *
 * The reader and the golden labels write different shapes, so a reading is scored on the fields both hold: the intent, the
 * number of items, and for each item the product, the brand, the store, the count, the values of its details and its price
 * limit. A detail's name differs between the shapes ("color" against "colour", an option against a free-form want), so
 * details are compared by their values alone. Products and trips are scored apart, since a trip's dates and party sit in the
 * search's booking fields and only its products line up field for field.
 */
import { createHash } from "node:crypto";

type Item = Record<string, any>;
export type Reading = { intent?: unknown; items?: Item[] };

const KIND_THING: Record<string, string> = { table: 'table', stay: 'hotel', flight: 'flight', car: 'rental car', ride: 'ride', food: 'food', ticket: 'tickets', class: 'class' };

/** The thing an ask is about, from the field its kind keeps it in (contract/kinds.ts): a product's type, a ticket's event, and so on. */
function thingOf(kind: string, d: Record<string, any>): string {
  const named = { product: d.productType, ticket: d.event, class: d.activity, food: d.items }[kind];
  return (typeof named === 'string' && named.trim()) || KIND_THING[kind] || kind;
}

/** The place a kind that is not a product names its seller by: a restaurant, a hotel. */
const sellerOf = (d: Record<string, any>) => d.store?.said || d.store?.domain || d.restaurant || d.hotel || undefined;

/** The search's MessageReading as the golden labels hold a reading: one item per ask, its wants as detail values. */
export function foldSearchReading(reading: unknown): Reading | null {
  const asks = (reading as { asks?: Array<{ intent?: string; likeliest?: { kind?: string; details?: Record<string, any> } }> } | null)?.asks;
  if (!Array.isArray(asks)) return null;
  return {
    intent: asks[0]?.intent ?? 'look',
    items: asks.map((a) => {
      const kind = a.likeliest?.kind ?? '';
      const d = a.likeliest?.details ?? {};
      const wants: any[] = [...(d.mustHaves ?? []), ...(d.niceToHaves ?? [])];
      const attributes: Record<string, string> = {};
      for (const w of wants) if (w.type === 'option') attributes[w.name] = w.value;
      wants.filter((w) => w.type === 'said').forEach((w, n) => { attributes[`said ${n}`] = w.said; });
      // New or used is a detail of the thing: "new headphones at Target and used at eBay" stays two asks.
      for (const w of wants) if (w.type === 'condition' && typeof w.condition === 'string') attributes.condition = w.condition;
      // A booking's places, as the shopper said them, are details the labels keep ("destination": "Paris"). Its dates are not
      // compared: the search writes a calendar day where the labels keep the shopper's words.
      for (const [name, place] of Object.entries({ place: d.place, origin: d.origin, destination: d.destination, pickup: d.pickupPlace ?? d.pickup, dropoff: d.dropoffPlace ?? d.dropoff })) {
        const said = (place as { said?: unknown } | null)?.said;
        if (typeof said === 'string' && said.trim()) attributes[name] = said;
      }
      const price = wants.find((w) => w.type === 'price' && w.maxCents != null);
      return {
        kind,
        productPhrase: thingOf(kind, d),
        brand: d.brand ?? wants.find((w) => w.type === 'brand')?.brand ?? undefined,
        model: d.model || undefined,
        merchant: sellerOf(d),
        quantity: d.quantity ?? 0,
        attributes,
        constraints: price ? { max_price: `${price.maxCents / 100} ${price.currency ?? 'USD'}` } : {},
      };
    }).reduce<Item[]>(oneAskPerStoreMerged, []),
  };
}

/**
 * The search reads the same product at several stores as one ask per store, so each store is searched (its prompt: "The same
 * product at several stores the shopper names is one ask per store"); the labels hold it as one item naming every store. Such
 * asks are one item here, their stores joined, so a rule the search keeps on purpose is never scored as a miss.
 */
function oneAskPerStoreMerged(out: Item[], item: Item): Item[] {
  // Compared with every key in order, so the order a reader listed the details in never keeps two stores apart.
  const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v);
  // Details compare by their values, so free-form wants listed in another order ("said 0" and "said 1" swapped) are the same.
  const sameThing = (a: Item, b: Item) => JSON.stringify(sorted({ ...a, merchant: null, attributes: values(a.attributes) })) === JSON.stringify(sorted({ ...b, merchant: null, attributes: values(b.attributes) }));
  // Any earlier item of the same product, wherever the reader listed it, at stores that do not yet include this one: two
  // bookings at one restaurant stay two items.
  const at = out.findIndex((o) => o.kind === 'product' && item.kind === 'product' && o.merchant && item.merchant && sameThing(o, item) && !store(o.merchant).split('|').includes(store(item.merchant)));
  if (at >= 0) {
    out[at] = { ...out[at]!, merchant: `${out[at]!.merchant}, ${item.merchant}` };
    return out;
  }
  out.push(item);
  return out;
}

export const COMPARED = ['exact', 'intent', 'items', 'product', 'brand', 'store', 'count', 'details', 'price limit'] as const;
export type Compared = (typeof COMPARED)[number];

const words = (v: unknown) => (typeof v === 'string' ? v.toLocaleLowerCase().replace(/[^\p{L}\p{N}\p{Sc}&.+\-%/ ]+/gu, ' ').replace(/\s+/g, ' ').trim() : '');
const oneStore = (w: string) => w.trim().replace(/^www\./, '').replace(/\.(com|co\.uk|net|org|shop|store)$/, '');
/** The stores a reading names, in any order: "Target, Nordstrom" and "Nordstrom and Target" are one answer. */
const store = (v: unknown) => (typeof v === 'string' || (v && typeof v === 'object') ? (v && typeof v === 'object' ? String((v as { name?: unknown }).name ?? '') : (v as string)) : '')
  .split(/,|\band\b/i).map((p) => oneStore(words(p))).filter(Boolean).sort().join('|');
const count = (v: unknown) => (typeof v === 'number' && v > 1 ? v : 0);
// A booking's dates and party are left out of the details on both sides: the search writes a calendar day and a count where
// the labels keep the shopper's words ("December 23", "2 adults"), so neither would ever match the other.
const UNCOMPARED = /^(check-in|check-out|departure date|return date|date|time|guests|adults|children|party size|travellers|riders)$/i;
// The search writes a size with its system, as its prompt asks ("10 US"); the labels keep the number. A size system after the
// value is left off on both sides, so the same size reads the same.
const SIZE_SYSTEM = /\s+(?:us|uk|eu|au|jp|cm|mx|br)$/;
const values = (o: unknown) => Object.entries(o && typeof o === 'object' ? (o as Record<string, unknown>) : {})
  .filter(([k]) => !UNCOMPARED.test(k)).map(([, v]) => words(v)).filter(Boolean).sort().join('|');
/** Whether every word of a detail's value is already a word of either reader's product name: "laptop" of a laptop backpack. */
const inName = (v: unknown, names: string[]) => { const w = words(v); return !!w && names.some((n) => w.split(' ').every((x) => n.split(' ').includes(x))); };
/**
 * A reading's details against the label's: a size system the reader added is set aside only where the label gives the size
 * with none ("10 US" for "10"); a label that names one ("10 UK") holds the reader to it.
 *
 * Two conventions of the search reader count as no miss. A free-form want ("said") is a soft want the search ranks by, kept
 * on purpose for what a thing is for, who it is for, the order to sort by, a deadline and what the shopper ruled out ("for
 * my trip to Japan", "cheapest", "no pink"): it counts only when it gives a detail the label holds. And a detail whose every
 * word is already in the product's name, as either side wrote it, ("laptop" of a laptop backpack, "folding" of a folding table) is set aside on
 * both sides, since the name already holds it.
 */
const detailsRight = (label: Item, reading: Item): boolean => {
  const name = [words(label.productPhrase), words(reading.productPhrase)];
  const l = Object.fromEntries(Object.entries((label.attributes ?? {}) as Record<string, unknown>).filter(([, v]) => !inName(v, name)));
  const held = new Set(Object.values(l).map(words));
  const r = Object.fromEntries(Object.entries((reading.attributes ?? {}) as Record<string, unknown>)
    .filter(([k, v]) => !inName(v, name) && (!/^said \d+$/.test(k) || held.has(words(v)))));
  for (const [k, v] of Object.entries(r)) {
    const labelled = Object.entries(l).find(([lk]) => lk.toLowerCase() === k.toLowerCase())?.[1];
    if (/^size$/i.test(k) && typeof v === 'string' && typeof labelled === 'string' && !SIZE_SYSTEM.test(words(labelled))) r[k] = words(v).replace(SIZE_SYSTEM, '');
  }
  return values(l) === values(r);
};
const SYMBOLS: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY' };
/** A price limit as its amount and its currency, "$1,000" and "1000 USD" alike; a limit that names no currency is in dollars. */
export const priceOf = (o: unknown) => {
  const v = (o as Record<string, unknown> | null)?.max_price;
  if (typeof v !== 'string') return '';
  const n = v.replace(/,(?=\d{3}\b)/g, '').match(/\d+(?:\.\d+)?/);
  if (!n) return '';
  const code = v.match(/\b[A-Z]{3}\b/)?.[0] ?? Object.entries(SYMBOLS).find(([s]) => v.includes(s))?.[1] ?? 'USD';
  return `${Number(n[0])} ${code}`;
};
const intentOf = (v: unknown) => { const w = words(v); return w === 'search' ? 'look' : w; };

/**
 * Whether a reading names the labelled product. Besides the same words, two ways the search names a product on purpose count:
 * the thing's type with the name in its model field ("smartphone", model "iPhone 15", for the label's "iPhone 15"), and a
 * word of type before the labelled thing ("phone case" for "case", "video game" for "game"), which its prompt asks for so a
 * store's search finds the right kind of thing. A different thing ("sandals" for "red sandals") is still wrong.
 */
export function productRight(label: Item, reading: Item): boolean {
  const want = words(label.productPhrase);
  const got = words(reading.productPhrase);
  if (want === got) return true;
  // The name in the model field counts only when the type is the whole device it names, never a part or an accessory of it: a
  // phone case or a smartphone screen for iPhone 15 is no iPhone 15.
  if (want && want === words(reading.model) && WHOLE_DEVICES.has(got)) return true;
  // A label that names a title as the thing ("Find Me Guilty") is right when the reader names its kind and holds the title.
  const title = words(((reading.attributes ?? {}) as Record<string, unknown>).title);
  if (want && want === title && WHOLE_DEVICES.has(got)) return true;
  if (sameWordsApart(label, reading)) return true;
  if (!want || !got.endsWith(` ${want}`)) return false;
  // Only a word of category, or a detail the label itself keeps ("folding" of a folding table), may come before it: "phone case"
  // for "case", never "hot water bottle" for "water bottle".
  const head = want.split(' ').pop()!;
  const known = new Set([...(CATEGORY_WORDS[head] ?? []), ...Object.values((label.attributes as Record<string, unknown>) ?? {}).flatMap((v) => words(v).split(' '))]);
  return got.slice(0, -want.length).trim().split(' ').every((w) => known.has(w));
}

/** One word in its singular, so "controllers" and "controller" name the same thing. */
const one = (w: string) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const wordsOf = (v: unknown) => words(v).split(' ').filter(Boolean).map(one);
/**
 * The same product when one side keeps in its name what the other keeps apart: an option, a model or a title ("red sandals"
 * against "sandals" with the colour red, "Pegasus 41 running shoes" against "running shoes" with the model Pegasus 41). Each
 * name's words are the other's name, the other's details and model, or a word of category, both end in the same word, and
 * the words both names keep come in the same order:
 * "sandals" with no colour is still not "red sandals", "hot water bottle" is still not "water bottle", and "chocolate milk" is
 * not "milk chocolate".
 */
function sameWordsApart(label: Item, reading: Item): boolean {
  // Only an option, a model or a title moves out of the name: a free-form want ("no red") never stands for a word of it.
  const details = (i: Item) => [...Object.entries((i.attributes as Record<string, unknown>) ?? {}).filter(([k]) => !/^said \d+$/.test(k)).map(([, v]) => v), i.model].flatMap(wordsOf);
  const want = wordsOf(label.productPhrase);
  const got = wordsOf(reading.productPhrase);
  // The last word is what the thing is, so it stays the same on both sides: "chocolate milk" is not "milk chocolate".
  if (!want.length || !got.length || want.at(-1) !== got.at(-1)) return false;
  const category = (head: string) => (CATEGORY_WORDS[head] ?? []).map(one);
  const wantHas = new Set([...want, ...details(label), ...category(want.at(-1)!)]);
  const gotHas = new Set([...got, ...details(reading)]);
  // The words both names keep, leaving out any word either side also holds as a detail, stay in the same order: "chocolate
  // milk powder" is not "milk chocolate powder", while "Game of Thrones board game" still names "board game" titled Game of Thrones.
  const moved = new Set([...details(label), ...details(reading)]);
  const kept = (a: string[], b: string[]) => a.filter((w) => b.includes(w) && !moved.has(w)).join(' ');
  return want.every((w) => gotHas.has(w)) && got.every((w) => wantHas.has(w)) && kept(want, got) === kept(got, want);
}

/** The types a reader names a named device by, its model in the model field: a smartphone for "iPhone 15", a camera for "Mark I". */
const WHOLE_DEVICES = new Set(['smartphone', 'phone', 'cell phone', 'mobile phone', 'laptop', 'tablet', 'camera', 'digital camera', 'game console', 'video game console', 'console', 'headphones', 'earbuds', 'wireless earbuds', 'smartwatch', 'watch', 'tv', 'television', 'speaker', 'smart speaker', 'e-reader', 'drone', 'building set', 'lego set', 'video game', 'board game', 'game', 'running shoes', 'shoes', 'sneakers', 'movie', 'film', 'book', 'album']);

/** For each thing, the words a reader puts before it to name its category, which name no other thing: a phone case is a case, a computer case is not. */
const CATEGORY_WORDS: Record<string, string[]> = {
  case: ['phone', 'tablet', 'laptop', 'camera'],
  cover: ['phone', 'tablet', 'laptop'],
  charger: ['phone', 'laptop', 'tablet', 'watch'],
  game: ['video', 'board', 'card'],
  console: ['game', 'video', 'gaming'],
  protector: ['screen'],
  filter: ['vacuum', 'air', 'water'],
  filters: ['vacuum', 'air', 'water'],
  bags: ['vacuum'],
  bag: ['vacuum'],
};

/** Which shared fields `reading` gets right against the golden label `truth`. */
export function comparedRight(truth: Reading, reading: Reading): Record<Compared, boolean> {
  const t = truth.items ?? [];
  const r = reading.items ?? [];
  const same = (f: (i: Item) => unknown) => t.length === r.length && t.every((x, i) => f(x) === f(r[i]!));
  const out = {
    intent: intentOf(truth.intent) === intentOf(reading.intent), items: t.length === r.length,
    product: t.length === r.length && t.every((x, i) => productRight(x, r[i]!)), brand: same((i) => words(i.brand)), store: same((i) => store(i.merchant)),
    count: same((i) => count(i.quantity)), details: t.length === r.length && t.every((x, i) => detailsRight(x, r[i]!)), 'price limit': same((i) => priceOf(i.constraints)),
  };
  return { exact: Object.values(out).every(Boolean), ...out };
}

// A destination or an origin alone can be a product's ("a travel adapter for Zürich"); a trip carries its dates or its party,
// or is a booking by what it is ("a hotel in Paris", undated).
const TRAVEL = /^(guests|adults|children|check-in|check-out|departure date|return date|trip type|date|time|party size)$/i;
// What the item is: its category when the label holds one ("restaurant reservation", "furniture"), else a booking's name
// that is never a product's. A bare "table" is furniture unless its category or its dates say a reservation.
const BOOKED_CATEGORY = /restaurant|reservation|hotel|lodging|flight|airfare|travel|car rental|ride|ticket|event|class/i;
const BOOKED_THING = /^(hotel|hotel room|stay|flights?|restaurant table|rental car|car rental|ride|tickets?)$/i;
const booked = (i: Item) => (typeof i.category === 'string' && i.category.trim() ? BOOKED_CATEGORY.test(i.category) : BOOKED_THING.test(String(i.productPhrase ?? '').trim()));
/** A golden ask about products alone: no item is a booking, or carries a trip's dates or party. */
export const isProductAsk = (label: Reading) => (label.items ?? []).every((i) =>
  !booked(i) && !Object.keys((i.attributes as object) ?? {}).some((k) => TRAVEL.test(k)));

/**
 * `set` names the golden set scored, its asks and their labels: two nights are compared field by field only when they scored
 * the same set, since approving or correcting a golden ask moves a share with no change in the reader.
 */
export interface ReaderScore { right: Record<Compared, number>; of: number; productRight: Record<Compared, number>; productOf: number; missed: number; p50Ms: number | null; p90Ms: number | null; set?: string }

/** A short name for a golden set: its asks and labels, in order, hashed. */
export const setOf = (golden: Array<{ ask: string; label: unknown }>) => createHash('sha256').update(JSON.stringify([SCORING, golden.map((g) => [g.ask, g.label])])).digest('hex').slice(0, 12);

/**
 * The scoring's version, named into each night's set: a night scored under a changed scoring is never set against one scored
 * under the scoring before, as a changed golden set is not. Change it with any change to how a reading is scored.
 */
export const SCORING = '2026-12-02.2';

const zero = () => Object.fromEntries(COMPARED.map((f) => [f, 0])) as Record<Compared, number>;
const pctl = (ms: number[], p: number) => { if (!ms.length) return null; const s = [...ms].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]!; };
export function score(golden: Array<{ label: Reading }>, readings: Array<{ reading: Reading | null; ms: number }>): ReaderScore {
  const s: ReaderScore = { right: zero(), of: golden.length, productRight: zero(), productOf: 0, missed: 0, p50Ms: null, p90Ms: null };
  golden.forEach((g, i) => {
    const product = isProductAsk(g.label);
    if (product) s.productOf += 1;
    const r = readings[i]?.reading;
    if (!r) { s.missed += 1; return; }
    const x = comparedRight(g.label, r);
    for (const f of COMPARED) if (x[f]) { s.right[f] += 1; if (product) s.productRight[f] += 1; }
  });
  const ms = readings.filter((r) => r.reading).map((r) => r.ms);
  s.p50Ms = pctl(ms, 0.5);
  s.p90Ms = pctl(ms, 0.9);
  return s;
}


export const NAMES: Record<Compared, string> = { exact: "Exact", intent: "Intent", items: "Items", product: "Product", brand: "Brand", store: "Store", count: "Count", details: "Details", "price limit": "Price" };

/** A share, in points, a field may fall from one run to the next before the eval fails it. */
export const DROP_POINTS = 3;

/** One run's shares, as the next run reads them back. */
export interface RunScore { products: { right: Record<Compared, number>; of: number }; all: { right: Record<Compared, number>; of: number }; set?: string }

export const runScoreOf = (s: ReaderScore): RunScore => ({ products: { right: s.productRight, of: s.productOf }, all: { right: s.right, of: s.of }, ...(s.set ? { set: s.set } : {}) });

export const points = (t: { right: Record<Compared, number>; of: number }, f: Compared) => (t.of ? (100 * t.right[f]) / t.of : 0);

/** The fields that fell more than DROP_POINTS from `before` to `today`, products first, each once. */
export function drops(today: RunScore, before: RunScore): Compared[] {
  const out = new Set<Compared>();
  for (const scope of ["products", "all"] as const) {
    for (const f of COMPARED) if (points(before[scope], f) - points(today[scope], f) > DROP_POINTS) out.add(f);
  }
  return [...out];
}
