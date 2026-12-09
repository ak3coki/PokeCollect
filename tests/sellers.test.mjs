// Vendeurs: per-seller figures (js/seller-stats.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newAgg, addListing, useful, summarize, rank } from '../js/seller-stats.js';

const make = (n, ratio, mine) => {
  const a = newAgg();
  for (let i = 0; i < n; i++) addListing(a, { auction: false, offer: i % 2 === 0, ship: 2, ratio, mine: i < mine, mineOk: i < mine, era: 'SM', type: 'reverse' });
  a.n = n + 5;
  return a;
};

test('kept: 20 sure listings or 3 missing', () => {
  assert.equal(useful(make(19, 1, 2)), false);
  assert.equal(useful(make(20, 1, 0)), true);
  assert.equal(useful(make(4, 1, 3)), true);
});

test('good seller and not enough data', () => {
  const s = summarize({ '2026-12-09': { a: make(25, 0.8, 6) } }, 'a');
  assert.equal(s.enough, true); assert.equal(s.good, true);
  assert.ok(Math.abs(s.median - 0.825) < 1e-9); assert.equal(s.under, 100); assert.equal(s.ship, 2);
  assert.deepEqual([s.top.era, s.top.type], ['SM', 'reverse']);
  const few = summarize({ '2026-12-09': { b: make(9, 0.5, 9) } }, 'b');
  assert.equal(few.enough, false); assert.equal(few.median, null); assert.equal(few.good, false);
  const dear = summarize({ '2026-12-09': { c: make(30, 1.3, 9) } }, 'c');
  assert.equal(dear.good, false);
});

test('ranking by missing at or under the reference', () => {
  const days = { '2026-12-09': { a: make(25, 0.8, 2), b: make(25, 1.2, 7) } };
  assert.deepEqual(rank(['a', 'b'].map(id => summarize(days, id))).map(s => s.id), ['b', 'a']);
});
