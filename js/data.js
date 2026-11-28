// Local reference data: Pokémon names/evolution chains and TCG sets (dates, eras).
const base = new URL('../data/', import.meta.url);

let pokemon = [];          // [[dexId, name, chainId]]
const byDex = new Map();   // dexId -> { id, name, chain }
let sets = {};             // setId -> [releaseDate, serieId, officialAbbreviation]
let ptcgSets = {};         // TCGdex setId -> pokemontcg.io setId (fallback images)
let dexSets = {};          // Dex set prefix -> TCGdex setId (when it differs from pokemontcg.io)

export async function loadData() {
  const [p, s, pt, dx] = await Promise.all(['pokemon.json', 'sets.json', 'ptcg-sets.json', 'dex-sets.json']
    .map(f => fetch(new URL(f, base)).then(r => r.json())));
  pokemon = p; sets = s; ptcgSets = pt; dexSets = dx;
  for (const [id, name, chain] of p) byDex.set(id, { id, name, chain });
}

export const getPokemon = dexId => byDex.get(dexId);
export const allPokemon = () => pokemon.map(([id, name]) => ({ id, name }));

// Whole evolution family of a Pokémon (same PokéAPI chain), in dex order.
export function evolutionLine(dexId) {
  const chain = byDex.get(dexId)?.chain;
  return pokemon.filter(p => p[2] === chain).map(p => p[0]);
}

export const getSet = setId => sets[setId];
export const getPtcgSet = setId => ptcgSets[setId];
export const setTables = () => ({ dexSets, ptcgSets });
export const addSet = (setId, info) => { sets[setId] = info; };

export const ERAS = ['WOTC', 'EX', 'DP', 'HGSS', 'BW', 'XY', 'SM', 'SWSH', 'SV', 'MEGA'];
const SERIE_ERA = {
  base: 'WOTC', gym: 'WOTC', neo: 'WOTC', lc: 'WOTC', ecard: 'WOTC',
  ex: 'EX', dp: 'DP', pl: 'DP', hgss: 'HGSS', col: 'HGSS',
  bw: 'BW', xy: 'XY', sm: 'SM', swsh: 'SWSH', sv: 'SV', me: 'MEGA',
};
// For mixed series (promos, POP, trainer kits, McDonald's): use the release date.
const ERA_START = [
  ['2025-09-01', 'MEGA'], ['2023-03-01', 'SV'], ['2020-02-01', 'SWSH'], ['2017-02-01', 'SM'],
  ['2014-02-01', 'XY'], ['2011-04-01', 'BW'], ['2010-02-01', 'HGSS'], ['2007-05-01', 'DP'],
  ['2003-06-01', 'EX'], ['0000', 'WOTC'],
];
export function eraOf(serieId, date) {
  if (SERIE_ERA[serieId]) return SERIE_ERA[serieId];
  if (!date) return null;
  return ERA_START.find(([d]) => date >= d)[1];
}
