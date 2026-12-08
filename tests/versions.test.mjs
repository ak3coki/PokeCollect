// Version reading tests (js/version-rules.js): must pass before every deployment of the matching module.
// Run: node --test tests/   Expected: a version key, '?' (version à confirmer) or 'X' (listing excluded: not English).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setVersionAliases } from '../js/bulba-parse.js';
import { readVersion, pickVersion, nonEnglish } from '../js/version-rules.js';
import { excluded } from '../js/listing-match.js';

setVersionAliases(JSON.parse(readFileSync(new URL('../data/version-aliases.json', import.meta.url), 'utf8')));

const V = (key, label, custom = key.startsWith('b:')) => ({ key, label, custom });
const CARDS = {
  // Base Set holo (Charizard 4/102): Unlimited holo, Shadowless (Unlimited), 1st Edition Shadowless.
  bs: [V('holo', 'Holo'), V('b:shadowless', 'Shadowless'), V('b:first+shadowless', '1st Edition Shadowless')],
  // Base Set non-holo (Charmander 46/102), with the 1999-2000 print.
  bsn: [V('normal', 'Normal'), V('b:shadowless', 'Shadowless'), V('b:first+shadowless', '1st Edition Shadowless'), V('b:print9900', '1999-2000 print')],
  // Base Set as my collection has it: base « 1st edition » + my own versions imported from Dex.
  bsDex: [V('normal', 'Normale'), V('firstEdition', '1st edition'), V('cmx1', 'Shadowless', true), V('cmx2', 'Unlimited (1999–2000)', true)],
  bsPerso: [V('normal', 'Normale'), V('cmx1', 'Shadowless', true), V('cmx3', '1st Edition (Shadowless)', true)],
  // Jungle / Fossil / Team Rocket / Gym / Neo: Unlimited and 1st Edition.
  wotc: [V('holo', 'Holo'), V('firstEdition', '1st Edition')],
  // Base Set 2 / Legendary Collection: no 1st Edition, no Shadowless.
  bs2: [V('holo', 'Holo'), V('reverse', 'Reverse Holo')],
  // Modern card with stamps and patterns.
  mod: [V('normal', 'Normal'), V('reverse', 'Reverse Holo'), V('b:prerelease', 'Prerelease'), V('b:prerelease+staff', 'Staff Prerelease'),
    V('b:expansionstamp', 'Expansion Stamp'), V('b:cosmos', 'Cosmos Holo'), V('b:masterball', 'Master Ball Pattern'), V('b:pokeball', 'Poké Ball Pattern'),
    V('b:crackedice', 'Cracked Ice Holo'), V('b:play', 'Play! Pokémon')],
  // Holo-only modern rare (normal does not exist).
  rare: [V('holo', 'Holo'), V('reverse', 'Reverse Holo'), V('b:tinsel', 'Tinsel Holo')],
  // e-Reader era (Expedition…): holo, reverse, No e-Reader Logo error.
  er: [V('holo', 'Holo'), V('reverse', 'Reverse Holo'), V('b:noereader', 'No e-Reader Logo')],
  // Black Star Promo with event stamps.
  promo: [V('holo', 'Holo'), V('b:staff', 'Staff'), V('b:league', 'Pokémon League'), V('b:city', 'City Championships'),
    V('b:pokemonday', 'Pokémon Day'), V('b:distributor', 'Distributor Meeting'), V('b:play', 'Play! Pokémon'), V('b:gamestop', 'GameStop'),
    V('b:ebgames', 'EB Games'), V('b:pokemoncenter', 'Pokémon Center'), V('b:toysrus', 'Toys "R" Us'), V('b:buildabear', 'Build-A-Bear Workshop'),
    V('b:wizardworld', 'Wizard World'), V('b:horizons+pokemoncenter', 'Pokémon Center · Pokémon Horizons'), V('b:wcd:bls', 'World Championships Deck: B-L-S')],
  // Wizards Black Star Promo with the W stamp version unknown to the catalogue.
  wp: [V('holo', 'Holo')],
};

const CASES = [
  // --- WOTC: Unlimited / Shadowless / 1st Edition / 1st Edition Shadowless / 1999-2000 ---
  ['Charizard 4/102 Base Set Holo Rare WOTC 1999', 'bs', 'holo'],
  ['Charizard 4/102 Base Set Unlimited Holo', 'bs', 'holo'],
  ['Charizard Base Set Shadowless Holo 4/102', 'bs', 'b:shadowless'],
  ['Charizard 4/102 Shadow Less Base Set', 'bs', 'b:shadowless'],
  ['Charizard 4/102 shadow-less holo', 'bs', 'b:shadowless'],
  ['Charizard 4/102 Base Set 1st Edition Shadowless Holo', 'bs', 'b:first+shadowless'],
  ['Charizard 4/102 1st Edition Base Set', 'bs', 'b:first+shadowless'],
  ['Charizard 4/102 1st ed Base Set holo', 'bs', 'b:first+shadowless'],
  ['Charizard 4/102 1ed base', 'bs', 'b:first+shadowless'],
  ['Charizard 4/102 First Edition Base Set', 'bs', 'b:first+shadowless'],
  ['Charizard 4/102 1st. Edition base set', 'bs', 'b:first+shadowless'],
  ['Charmander 46/102 Base Set Shadowless NM', 'bsn', 'b:shadowless'],
  ['Charmander 46/102 Base Set 1999-2000 print', 'bsn', 'b:print9900'],
  ['Charmander 46/102 Base Set Unlimited NM', 'bsn', 'normal'],
  ['Charmander 46/102 Base Set Shadowless not 1st edition', 'bsn', 'b:shadowless'],
  ['Charmander 46/102 Base Set not shadowless', 'bsn', 'normal'],
  ['Charmander 46/102 Base Set 1st Edition Shadowless', 'bsDex', 'firstEdition'],
  ['Charmander 46/102 Base Set 1st Edition', 'bsDex', 'firstEdition'],
  ['Charmander 46/102 Base Set Shadowless', 'bsDex', 'cmx1'],
  ['Charmander 46/102 Base Set', 'bsDex', 'normal'],
  ['Charmander 46/102 1st ed shadowless', 'bsPerso', 'cmx3'],
  ['Charmander 46/102 shadowless unlimited', 'bsPerso', 'cmx1'],
  ['Scyther 10/64 Jungle 1st Edition Holo', 'wotc', 'firstEdition'],
  ['Scyther 10/64 Jungle Holo 1st Ed', 'wotc', 'firstEdition'],
  ['Scyther 10/64 Jungle Holo Unlimited', 'wotc', 'holo'],
  ['Scyther 10/64 Jungle Holo', 'wotc', 'holo'],
  ['Scyther 10/64 Jungle shadowless holo', 'wotc', '?'], // Shadowless exists only in Base Set
  ['Venusaur 18/130 Base Set 2 1st Edition', 'bs2', '?'], // no 1st Edition in Base Set 2
  // --- Negations, hedges, contradictions ---
  ['Charizard 4/102 Base Set Holo NOT 1st Edition', 'bs', 'holo'],
  ['Charizard 4/102 like 1st edition shadowless', 'bs', '?'],
  ['Charizard 4/102 Base Set 1st Edition? holo', 'bs', '?'],
  ['Charizard 4/102 possibly shadowless base set', 'bs', '?'],
  ['Charizard 4/102 maybe shadowless', 'bs', '?'],
  ['Charizard 4/102 base set shadowless 1st edition unlimited', 'bs', '?'],
  ['Charizard 4/102 Base Set 1st Edition or Unlimited', 'bs', '?'],
  ['Charizard 4/102 1st/unlimited base set', 'bs', '?'],
  ['Charizard 4/102 Base Set shadowless?', 'bs', '?'],
  ['Charmander 46/102 Base Set shadowless 1999-2000', 'bsn', '?'],
  ['Scyther 10/64 Jungle could be 1st edition', 'wotc', '?'],
  ['Scyther 10/64 Jungle unsure if 1st edition', 'wotc', '?'],
  // --- Holo / non-holo / reverse / patterns ---
  ['Pikachu 027/198 Scarlet Violet', 'mod', 'normal'],
  ['Pikachu 027/198 Scarlet Violet Reverse Holo', 'mod', 'reverse'],
  ['Pikachu 027/198 SV rev holo', 'mod', 'reverse'],
  ['Pikachu 027/198 Non-Holo', 'mod', 'normal'],
  ['Pikachu 027/198 non holo regular', 'mod', 'normal'],
  ['Pikachu 027/198 Reverse Holo Non Holo', 'mod', '?'],
  ['Pikachu 027/198 Cosmos Holo', 'mod', 'b:cosmos'],
  ['Pikachu 027/198 Cracked Ice Holo', 'mod', 'b:crackedice'],
  ['Pikachu 027/198 Master Ball Reverse Holo', 'mod', 'b:masterball'],
  ['Pikachu 027/198 Poke Ball Reverse', 'mod', 'b:pokeball'],
  ['Pikachu 027/198 Tinsel Holo', 'mod', '?'], // no Tinsel version for this card
  ['Mew ex 151/165 holo', 'rare', 'holo'],
  ['Mew ex 151/165', 'rare', 'holo'],
  ['Mew ex 151/165 Tinsel Holo', 'rare', 'b:tinsel'],
  // --- Stamps ---
  ['Pikachu 027/198 Prerelease Stamp', 'mod', 'b:prerelease'],
  ['Pikachu 027/198 Staff Prerelease', 'mod', 'b:prerelease+staff'],
  ['Pikachu 027/198 Scarlet Violet Expansion Stamp', 'mod', 'b:expansionstamp'],
  ['Pikachu 027/198 Play! Pokemon Stamp', 'mod', 'b:play'],
  ['Pikachu 027/198 Prize Pack', 'mod', 'b:play'],
  ['Pikachu 027/198 no stamp', 'mod', 'normal'],
  ['Pikachu 027/198 unstamped regular', 'mod', 'normal'],
  ['Pikachu 027/198 prerelease no stamp', 'mod', '?'],
  ['Pikachu 027/198 W stamp', 'mod', '?'], // a stamp written but unknown for this card: never the plain version
  ['Pikachu SWSH039 Staff promo', 'promo', 'b:staff'],
  ['Pikachu SWSH039 Pokemon League stamp', 'promo', 'b:league'],
  ['Pikachu SWSH039 City Championships', 'promo', 'b:city'],
  ['Pikachu SWSH039 Pokemon Day 2023', 'promo', 'b:pokemonday'],
  ['Pikachu SWSH039 Distributor Meeting', 'promo', 'b:distributor'],
  ['Pikachu SWSH039 GameStop promo', 'promo', 'b:gamestop'],
  ['Pikachu SWSH039 Game Stop exclusive', 'promo', 'b:gamestop'],
  ['Pikachu SWSH039 EB Games', 'promo', 'b:ebgames'],
  ['Pikachu SWSH039 Pokemon Center exclusive', 'promo', 'b:pokemoncenter'],
  ['Pikachu SWSH039 Pokemon Centre Pokemon Horizons promo', 'promo', 'b:horizons+pokemoncenter'],
  ['Pikachu SWSH039 Toys R Us', 'promo', 'b:toysrus'],
  ['Pikachu SWSH039 Build-A-Bear', 'promo', 'b:buildabear'],
  ['Pikachu SWSH039 Wizard World', 'promo', 'b:wizardworld'],
  ['Pikachu SWSH039 promo holo', 'promo', 'holo'],
  ['Pikachu SWSH039 like staff stamp', 'promo', '?'],
  ['Pikachu 4 Wizards Black Star Promo W Stamp', 'wp', '?'],
  // --- Errors and print variants ---
  ['Charizard 6/165 Expedition e-Reader Holo', 'er', 'holo'],
  ['Charizard 6/165 Expedition Holo No e-Reader Logo', 'er', 'b:noereader'],
  ['Charizard 6/165 Expedition holo without e reader', 'er', 'b:noereader'],
  ['Charizard 6/165 Expedition Reverse Holo e-Reader', 'er', 'reverse'],
  ['Pikachu SWSH039 World Championships Deck gold border', 'promo', 'b:wcd:bls'],
  ['Pikachu SWSH039 WCD not tournament legal', 'promo', 'b:wcd:bls'],
  ['Mew ex 151/165 gold border not for tournament play', 'rare', '?'],
  // --- Japanese vs English (excluded) ---
  ['Pikachu 025/165 SV2a Pokemon Card 151 Japanese', 'mod', 'X'],
  ['Pikachu 001/SV-P Promo', 'mod', 'X'],
  ['Charizard ex 201/165 sv2a', 'mod', 'X'],
  ['Pikachu VMAX Climax 003/184', 'mod', 'X'],
  ['Charizard 4/102 Base Set JPN', 'bs', 'X'],
];

test(`batterie de ${CASES.length} titres`, () => {
  const fails = [];
  for (const [title, card, want] of CASES) {
    const gone = excluded(title) || nonEnglish(title);
    const r = gone ? null : pickVersion(readVersion(title), CARDS[card]);
    const got = gone ? 'X' : r.v ? r.v.key : '?';
    if (got !== want) fails.push(`${title}  →  ${got} (attendu ${want}; indices ${JSON.stringify(gone ? [] : readVersion(title))})`);
  }
  assert.ok(CASES.length >= 60, 'au moins 60 titres');
  assert.deepEqual(fails, []);
});

test('version à confirmer : versions plausibles pour la référence prudente', () => {
  const r = pickVersion(readVersion('Charizard 4/102 like 1st edition shadowless'), CARDS.bs);
  assert.equal(r.v, null);
  assert.ok(r.cands.includes('holo'));
});
