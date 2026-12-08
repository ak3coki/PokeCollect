// Same card under two names: signatures and the duplicate detector (js/version-dups.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setVersionAliases, signature, holoSig, displayName, refreshVersion } from '../js/bulba-parse.js';
import { findDups } from '../js/version-dups.js';

setVersionAliases(JSON.parse(readFileSync(new URL('../data/version-aliases.json', import.meta.url), 'utf8')));
const V = (key, label, custom = key.startsWith('b:') || !['normal', 'holo', 'reverse', 'firstEdition'].includes(key)) => ({ key, label, custom });

test('« Reverse » counts anywhere in the name', () => {
  assert.equal(signature('Reverse Cosmos Holo (Costco Exclusive)'), 'cosmos+reverse');
  assert.equal(signature('Cosmos Holo'), 'cosmos');
  assert.equal(signature('Reverse Holo (Cosmos)'), 'cosmos+reverse');
  assert.equal(displayName('Cosmos Reverse Holo 151 Mini Tin 5-Pack Costco exclusive'), 'Reverse Cosmos Holo');
});

test('30th Celebration stamp', () => {
  assert.equal(signature('30th Celebration Reverse Holo'), 'celebration30+reverse');
  assert.equal(signature('30th Anniversary'), 'celebration30');
  const v = refreshVersion({ name: 'Reverse Holo', sig: 'reverse', note: 'Reverse Holo Pokémon 30th Anniversary stamped Espeon ex 30th Celebration Battle Deck exclusive' });
  assert.equal(v.sig, 'celebration30+reverse');
});

test('holo pattern tells two Play! Pokémon prints apart', () => {
  assert.equal(signature('Play! Pokémon (Cosmos Holo)'), 'play');
  assert.equal(holoSig('Play! Pokémon (Cosmos Holo)'), 'cosmos+play');
  assert.equal(holoSig('Play! Pokémon'), 'play');
});

test('duplicate detector', () => {
  const kinds = vs => findDups(vs).map(d => d.kind);
  // real distinct prints: nothing flagged
  assert.deepEqual(kinds([V('normal', 'Normale'), V('reverse', 'Reverse holo'), V('cx1', 'Cosmos Holo'), V('cx2', 'Reverse Holo (Cosmos)')]), []);
  assert.deepEqual(kinds([V('cx1', 'No e-Reader Logo'), V('cx2', 'Reverse Holo (No e-Reader Logo)')]), []);
  assert.deepEqual(kinds([V('cx1', 'Play! Pokémon'), V('cx2', 'Play! Pokémon (Cosmos Holo)')]), []);
  assert.deepEqual(kinds([V('normal', 'Normale'), V('cx1', 'Unlimited (1999–2000)'), V('cx2', "Beginner's Session")]), []);
  // duplicates
  assert.deepEqual(kinds([V('cx1', 'Reverse Holo (Cosmos)'), V('b:cosmos+reverse', 'Reverse Cosmos Holo')]), ['même version']);
  assert.deepEqual(kinds([V('reverse', 'Reverse holo'), V('b:reverse', 'Reverse Holo')]), ['répète une version de base']);
  assert.deepEqual(kinds([V('cx1', 'Play! Pokémon'), V('b:play+reverse', 'Reverse Holo · Play! Pokémon')]), ['ne diffèrent que par « Reverse »']);
  assert.deepEqual(kinds([V('reverse', 'Reverse holo'), V('cx1', 'Expansion Stamp')]), ['Expansion Stamp à côté de la Reverse']);
  const P = (key, label, usd, ref) => ({ ...V(key, label), usd, ref });
  assert.deepEqual(kinds([P('cx1', 'Play! Pokémon', 224.9), P('b:library', 'Library', 224.95, '695479|Reverse Holofoil')]), ['même prix, à confirmer']);
  assert.deepEqual(kinds([P('cx1', 'Calendar', 0.3), P('b:library', 'Library', 0.3, '1|Normal')]), []);
  assert.deepEqual(kinds([V('firstEdition', '1st edition'), V('cx1', '1st Edition (Shadowless)'), V('b:first+shadowless', '1st Edition Shadowless')]).length, 1);
});
