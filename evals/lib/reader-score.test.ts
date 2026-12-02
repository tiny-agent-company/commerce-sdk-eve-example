/**
 * The search reader is scored on the fields the golden labels hold (reader-score.ts), as the nightly ask labels job scored it.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { COMPARED, comparedRight, productRight, drops, foldSearchReading, isProductAsk, priceOf } from './reader-score.ts';

// The search's reading of "red running shoes under $100 at target", as its understand step answered on 2026-11-30.
const SEARCH_READ = {
  asks: [{
    intent: 'look',
    likeliest: {
      kind: 'product',
      details: {
        kind: 'product', productType: 'running shoes', brand: null, model: null, store: { said: 'target', domain: 'target.com' }, quantity: 1,
        mustHaves: [{ type: 'option', name: 'color', value: 'red' }, { type: 'price', minCents: null, maxCents: 10000, currency: 'USD' }],
        niceToHaves: [{ type: 'said', said: 'for trail running' }],
      },
    },
  }],
};
const LABEL = { intent: 'look', items: [{ productPhrase: 'running shoes', merchant: 'Target', attributes: { colour: 'red', activity: 'for trail running' }, constraints: { max_price: '100 USD' } }] };

describe('the search reader is scored on the fields the golden labels hold', () => {
  test('its store, options, free-form wants and price limit land where the label keeps them', () => {
    const r = comparedRight(LABEL, foldSearchReading(SEARCH_READ)!);
    assert.deepEqual(r, { exact: true, intent: true, items: true, product: true, brand: true, store: true, count: true, details: true, 'price limit': true });
  });

  test("details are compared by their values, so a detail's name never costs a reader the field", () => {
    const r = comparedRight({ items: [{ productPhrase: 'tee', attributes: { colour: 'black' } }] }, { items: [{ productPhrase: 'tee', attributes: { color: 'black' } }] });
    assert.equal(r.details, true);
  });

  test('a free-form want the label does not hold, such as a trip, a person or a colour ruled out, costs the reader nothing', () => {
    const tent = { productPhrase: 'tent', attributes: { 'said 0': 'for my trip to Japan', 'said 1': 'no pink' } };
    assert.equal(comparedRight({ items: [{ productPhrase: 'tent', attributes: {} }] }, { items: [tent] }).details, true);
  });

  test('a detail the label holds is still missed when the reader leaves it out or gets it wrong', () => {
    const label = { items: [{ productPhrase: 'coffee beans', attributes: { roast: 'light' } }] };
    assert.equal(comparedRight(label, { items: [{ productPhrase: 'coffee beans', attributes: {} }] }).details, false);
    assert.equal(comparedRight(label, { items: [{ productPhrase: 'coffee beans', attributes: { 'said 0': 'dark' } }] }).details, false);
    assert.equal(comparedRight(label, { items: [{ productPhrase: 'coffee beans', attributes: { 'said 0': 'light' } }] }).details, true);
  });

  test("a detail already in the product's name is no miss on either side", () => {
    const label = { items: [{ productPhrase: 'collagen', attributes: { form: 'powder', type: 'Type I' } }] };
    assert.equal(comparedRight(label, { items: [{ productPhrase: 'collagen powder', attributes: { type: 'type I' } }] }).details, true);
    assert.equal(comparedRight({ items: [{ productPhrase: 'laptop backpack', attributes: { use: 'laptop' } }] }, { items: [{ productPhrase: 'laptop backpack', attributes: {} }] }).details, true);
    assert.equal(comparedRight({ items: [{ productPhrase: 'table', attributes: { type: 'folding' } }] }, { items: [{ productPhrase: 'table', attributes: {} }] }).details, false);
  });

  test('an option, a model or a title kept apart from the product name names the same product', () => {
    assert.equal(productRight({ productPhrase: 'red sandals' }, { productPhrase: 'sandals', attributes: { color: 'red' } }), true);
    assert.equal(productRight({ productPhrase: 'Pegasus 41 running shoes' }, { productPhrase: 'running shoes', model: 'Pegasus 41' }), true);
    assert.equal(productRight({ productPhrase: 'Find Me Guilty' }, { productPhrase: 'movie', attributes: { title: 'Find Me Guilty' } }), true);
    assert.equal(productRight({ productPhrase: 'Game of Thrones board game' }, { productPhrase: 'board game', attributes: { title: 'Game of Thrones' } }), true);
    assert.equal(productRight({ productPhrase: 'filters' }, { productPhrase: 'vacuum filter' }), true);
  });

  test('a product name missing what the label names, or adding a word of its own, is still wrong', () => {
    assert.equal(productRight({ productPhrase: 'red sandals' }, { productPhrase: 'sandals', attributes: {} }), false);
    assert.equal(productRight({ productPhrase: 'band-aids' }, { productPhrase: 'adhesive bandages' }), false);
    assert.equal(productRight({ productPhrase: 'water bottle' }, { productPhrase: 'hot water bottle' }), false);
    assert.equal(productRight({ productPhrase: 'milk chocolate' }, { productPhrase: 'chocolate milk' }), false);
    assert.equal(productRight({ productPhrase: 'milk chocolate powder' }, { productPhrase: 'chocolate milk powder' }), false);
  });

  test('a free-form want never stands for a word of the product name, so the opposite colour is still wrong', () => {
    const r = comparedRight({ items: [{ productPhrase: 'red sandals', attributes: {} }] }, { items: [{ productPhrase: 'sandals', attributes: { 'said 0': 'no red' } }] });
    assert.equal(r.product, false);
    assert.equal(r.exact, false);
  });

  test('one ask read as two is wrong on the items and on every field of them', () => {
    const r = comparedRight({ items: [{ productPhrase: 'vacuum filter' }] }, { items: [{ productPhrase: 'vacuum filter' }, { productPhrase: 'vacuum filter' }] });
    assert.equal(r.items, false);
    assert.equal(r.product, false);
    assert.equal(r.exact, false);
  });

  test('a reading with no asks is no reading', () => {
    assert.equal(foldSearchReading({}), null);
  });
});

describe('a kind that is not a product is named by the field it keeps its thing in', () => {
  const one = (kind: string, details: Record<string, unknown>) => foldSearchReading({ asks: [{ intent: 'look', likeliest: { kind, details: { mustHaves: [], niceToHaves: [], ...details } } }] })!.items![0]!;
  test("a ticket's event, a class's activity and a food order's dishes are what is asked for", () => {
    assert.equal(one('ticket', { event: 'Taylor Swift' }).productPhrase, 'Taylor Swift');
    assert.equal(one('class', { activity: 'pottery' }).productPhrase, 'pottery');
    assert.equal(one('food', { items: 'pad thai', restaurant: 'Thai Basil' }).productPhrase, 'pad thai');
    assert.equal(one('food', { items: 'pad thai', restaurant: 'Thai Basil' }).merchant, 'Thai Basil');
  });
  test("a booking's place is one of its details, as the labels keep it", () => {
    const hotel = one('stay', { place: { said: 'Paris', city: 'Paris', country: 'FR', airport: '' } });
    assert.equal(comparedRight({ items: [{ productPhrase: 'hotel', attributes: { destination: 'Paris' } }] }, { items: [hotel] }).details, true);
  });

  test("a booking's dates and party are compared on neither side, so a right reading of a dated stay is right", () => {
    const hotel = one('stay', { place: { said: 'Paris', city: 'Paris', country: 'FR', airport: '' }, checkIn: '2026-12-23', guests: { adults: 2, children: 0 } });
    const label = { items: [{ productPhrase: 'hotel', attributes: { destination: 'Paris', 'check-in': 'December 23', 'check-out': 'January 3', guests: '2' } }] };
    assert.equal(comparedRight(label, { items: [hotel] }).exact, true);
  });

  test('a table, a stay or a flight is named by its kind, and a named restaurant or hotel is its seller', () => {
    assert.equal(one('table', { restaurant: 'Terzo' }).productPhrase, 'table');
    assert.equal(one('table', { restaurant: 'Terzo' }).merchant, 'Terzo');
    assert.equal(one('stay', { hotel: null }).productPhrase, 'hotel');
  });
});

describe('products and trips are shown apart', () => {
  test('an undated booking is a trip', () => {
    assert.equal(isProductAsk({ items: [{ productPhrase: 'hotel', attributes: { destination: 'Paris' } }] }), false);
    assert.equal(isProductAsk({ items: [{ productPhrase: 'table', category: 'restaurant reservation', attributes: {} }] }), false);
  });

  test('a folding table is furniture, whether or not its label names a category', () => {
    assert.equal(isProductAsk({ items: [{ productPhrase: 'table', category: 'furniture', attributes: { type: 'folding' } }] }), true);
    assert.equal(isProductAsk({ items: [{ productPhrase: 'table', attributes: { type: 'folding' } }] }), true);
  });

  test("an ask whose label carries a trip's dates or party is a trip", () => {
    assert.equal(isProductAsk(LABEL), true);
    assert.equal(isProductAsk({ items: [{ productPhrase: 'hotel', attributes: { 'check-in': 'Dec 23', guests: '2' } }] }), false);
  });

  test('a product for a place is a product', () => {
    assert.equal(isProductAsk({ items: [{ productPhrase: 'travel adapter', attributes: { destination: 'Zürich' } }] }), true);
  });
});

describe('a price limit is its amount and its currency', () => {
  test('"$1,000" and "1000 USD" are one limit, and euros are not dollars', () => {
    assert.equal(priceOf({ max_price: '$1,000' }), priceOf({ max_price: '1000 USD' }));
    assert.notEqual(priceOf({ max_price: '100 USD' }), priceOf({ max_price: '100 EUR' }));
    assert.equal(priceOf({ max_price: '€50' }), '50 EUR');
  });
});

describe("the search's own naming rules are not scored as misses", () => {
  test('one ask per store reads as the one labelled item with every store', () => {
    const r = foldSearchReading({ asks: ['Target', 'Nordstrom'].map((said) => ({ intent: 'look', likeliest: { kind: 'product', details: { productType: 'scarf', brand: null, model: null, store: { said, domain: null }, quantity: 1, mustHaves: [], niceToHaves: [] } } })) })!;
    assert.deepEqual(comparedRight({ intent: 'look', items: [{ productPhrase: 'scarf', merchant: 'Target, Nordstrom', attributes: {} }] }, r).exact, true);
  });

  test('the type with the name as its model names the product, and so does a word of type before it', () => {
    assert.equal(productRight({ productPhrase: 'iPhone 15' }, { productPhrase: 'smartphone', model: 'iPhone 15' }), true);
    assert.equal(productRight({ productPhrase: 'case' }, { productPhrase: 'phone case' }), true);
    assert.equal(productRight({ productPhrase: 'game' }, { productPhrase: 'video game' }), true);
  });

  test('a different thing is still wrong', () => {
    assert.equal(productRight({ productPhrase: 'red sandals' }, { productPhrase: 'sandals' }), false);
    assert.equal(productRight({ productPhrase: 'case' }, { productPhrase: 'casement' }), false);
    assert.equal(productRight({ productPhrase: 'iPhone 15' }, { productPhrase: 'smartphone' }), false);
    assert.equal(productRight({ productPhrase: 'water bottle' }, { productPhrase: 'hot water bottle' }), false);
    assert.equal(productRight({ productPhrase: 'table' }, { productPhrase: 'gaming table' }), false);
    assert.equal(productRight({ productPhrase: 'case' }, { productPhrase: 'computer case' }), false);
    assert.equal(productRight({ productPhrase: 'iPhone 15' }, { productPhrase: 'phone case', model: 'iPhone 15' }), false);
    assert.equal(productRight({ productPhrase: 'iPhone 15' }, { productPhrase: 'smartphone screen', model: 'iPhone 15' }), false);
  });

  test("a word before the thing that the label keeps as a detail names the same thing", () => {
    assert.equal(productRight({ productPhrase: 'table', attributes: { type: 'folding' } }, { productPhrase: 'folding table' }), true);
  });

  test('the same products at two stores merge, in whatever order the reader listed them', () => {
    const ask = (thing: string, said: string) => ({ intent: 'look', likeliest: { kind: 'product', details: { productType: thing, brand: null, model: null, store: { said, domain: null }, quantity: 1, mustHaves: [], niceToHaves: [] } } });
    const r = foldSearchReading({ asks: [ask('scarf', 'Target'), ask('boots', 'Target'), ask('scarf', 'Nordstrom'), ask('boots', 'Nordstrom')] })!;
    assert.deepEqual(r.items!.map((i) => [i.productPhrase, i.merchant]), [['scarf', 'Target, Nordstrom'], ['boots', 'Target, Nordstrom']]);
  });

  test('free-form wants listed in another order at another store still merge', () => {
    const ask = (said: string, wants: string[]) => ({ intent: 'look', likeliest: { kind: 'product', details: { productType: 'scarf', brand: null, model: null, store: { said, domain: null }, quantity: 1, mustHaves: [], niceToHaves: wants.map((w) => ({ type: 'said', said: w })) } } });
    assert.equal(foldSearchReading({ asks: [ask('Target', ['warm', 'for mom']), ask('Nordstrom', ['for mom', 'warm'])] })!.items!.length, 1);
  });

  test('new at one store and used at another stay two asks', () => {
    const ask = (said: string, condition: string) => ({ intent: 'look', likeliest: { kind: 'product', details: { productType: 'headphones', brand: null, model: null, store: { said, domain: null }, quantity: 1, mustHaves: [{ type: 'condition', condition }], niceToHaves: [] } } });
    assert.equal(foldSearchReading({ asks: [ask('Target', 'new'), ask('eBay', 'used')] })!.items!.length, 2);
  });

  test('two bookings at two restaurants stay two items', () => {
    const table = (restaurant: string, day: string) => ({ intent: 'look', likeliest: { kind: 'table', details: { restaurant, at: day, mustHaves: [], niceToHaves: [] } } });
    assert.equal(foldSearchReading({ asks: [table('Terzo', '2026-12-04T19:00'), table('Delfina', '2026-12-05T19:00')] })!.items!.length, 2);
  });

  test('two bookings at one restaurant stay two items', () => {
    const table = (day: string) => ({ intent: 'look', likeliest: { kind: 'table', details: { restaurant: 'Terzo', at: day, mustHaves: [], niceToHaves: [] } } });
    assert.equal(foldSearchReading({ asks: [table('2026-12-01T19:00'), table('2026-12-02T19:00')] })!.items!.length, 2);
  });

  test('the stores of one item are one answer in any order', () => {
    assert.equal(comparedRight({ items: [{ productPhrase: 'scarf', merchant: 'Target, Nordstrom' }] }, { items: [{ productPhrase: 'scarf', merchant: 'Nordstrom, Target' }] }).store, true);
    assert.equal(comparedRight({ items: [{ productPhrase: 'scarf', merchant: 'Target, Nordstrom' }] }, { items: [{ productPhrase: 'scarf', merchant: 'Target' }] }).store, false);
  });

  test('stores merge whatever order a reader listed the details in', () => {
    const at = (said: string, attributes: Record<string, string>) => ({ productPhrase: 'shoes', merchant: said, attributes, constraints: {} });
    const r = { intent: 'look', items: [at('Target', { color: 'red', size: '10' }), at('Nordstrom', { size: '10', color: 'red' })] };
    const merged = foldSearchReading({ asks: r.items.map((i) => ({ intent: 'look', likeliest: { kind: 'product', details: { productType: 'shoes', brand: null, model: null, store: { said: i.merchant, domain: null }, quantity: 1, mustHaves: Object.entries(i.attributes).map(([name, value]) => ({ type: 'option', name, value })), niceToHaves: [] } } })) })!;
    assert.equal(merged.items!.length, 1);
  });
});

describe('a size is its number, whatever system the reader writes after it', () => {
  test('"10 US" and "10" are one size, and "10" and "11" are not', () => {
    assert.equal(comparedRight({ items: [{ productPhrase: 'shoes', attributes: { size: '10' } }] }, { items: [{ productPhrase: 'shoes', attributes: { size: '10 US' } }] }).details, true);
    assert.equal(comparedRight({ items: [{ productPhrase: 'shoes', attributes: { size: '10' } }] }, { items: [{ productPhrase: 'shoes', attributes: { size: '11 US' } }] }).details, false);
  });

  test('a size system the label names holds the reader to it', () => {
    assert.equal(comparedRight({ items: [{ productPhrase: 'shoes', attributes: { size: '10 UK' } }] }, { items: [{ productPhrase: 'shoes', attributes: { size: '10 US' } }] }).details, false);
  });

  test("a place's country is never dropped as if it were a size system", () => {
    assert.equal(comparedRight({ items: [{ productPhrase: 'adapter', attributes: { destination: 'Cambridge UK' } }] }, { items: [{ productPhrase: 'adapter', attributes: { destination: 'Cambridge US' } }] }).details, false);
  });
});

describe('a run is set against the one before', () => {
  const t = (n: number) => ({ right: Object.fromEntries(COMPARED.map((f) => [f, n])) as Record<(typeof COMPARED)[number], number>, of: 10 });
  const run = (n: number) => ({ products: t(n), all: t(n) });
  test('a field that fell more than the line is named once; a smaller fall or a rise is not', () => {
    assert.deepEqual(drops(run(6), run(7)), [...COMPARED]);
    assert.deepEqual(drops(run(7), run(7)), []);
    assert.deepEqual(drops(run(8), run(7)), []);
    // 34% against 36% is 2 points: within the line.
    assert.deepEqual(drops({ ...run(0), products: { right: { ...t(0).right, exact: 34 } as never, of: 100 } }, { ...run(0), products: { right: { ...t(0).right, exact: 36 } as never, of: 100 } }), []);
  });
});
