// Session shopping searches: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sessionQueries, padded, versionTypes, sessionUrl } from '../js/session-query.js';

test('padded', () => {
  assert.equal(padded('5/214'), '005/214');
  assert.equal(padded('105/214'), null);
  assert.equal(padded('SM198'), null);
});

test('names AND numbers, zeros while short enough', () => {
  const q = sessionQueries([{ name: 'Chikorita', number: '5/214' }, { name: 'Cyndaquil', number: '39/214' }], 100, 'reverse');
  assert.deepEqual(q, ['(Chikorita,Cyndaquil) (5/214,005/214,39/214,039/214) reverse']);
  const one = sessionQueries([{ name: 'Torchic', number: '5/214' }], 100, 'reverse');
  assert.deepEqual(one, ['Torchic (5/214,005/214) reverse']);
});

test('split at max length, every query fits', () => {
  const cards = Array.from({ length: 40 }, (_, i) => ({ name: ['Bulbasaur', 'Charmander', 'Squirtle'][i % 3], number: `${i + 1}/214` }));
  const q = sessionQueries(cards, 100, 'reverse');
  assert.ok(q.length > 1);
  for (const s of q) assert.ok(s.length <= 100, s);
  const nums = q.flatMap(s => s.match(/\b\d+\/214/g)).filter(n => !n.startsWith('0'));
  assert.equal(new Set(nums).size, 40);
});

test('version types', () => {
  assert.deepEqual(versionTypes({ key: 'reverse' }), ['reverse']);
  assert.deepEqual(versionTypes({ key: 'b:x', custom: true, label: 'Cosmos Holo (tampon du set)' }).sort(), ['cosmos', 'stamp']);
  assert.deepEqual(versionTypes({ key: 'b:x', custom: true, label: 'Reverse Cosmos Holo' }).sort(), ['cosmos', 'reverse']);
  assert.deepEqual(versionTypes({ key: 'b:x', custom: true, label: 'League Promo (Staff)' }), ['stamp']);
  assert.deepEqual(versionTypes({ key: 'b:x', custom: true, label: "McDonald's Collection" }), ['fastfood']);
  assert.deepEqual(versionTypes({ key: 'b:x', custom: true, label: 'Cracked Ice Holo' }), ['holo']);
});

test('url options', () => {
  const u = sessionUrl('x', { canada: true, bin: true, sold: true });
  assert.match(u, /LH_LocatedIn=1/); assert.match(u, /LH_BIN=1/); assert.match(u, /LH_Sold=1&LH_Complete=1/);
});
