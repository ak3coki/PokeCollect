// Regenerates data/pokemon.json and data/sets.json. Run: node tools/build-data.mjs
// pokemon.json: [[dexId, "English name", evolutionChainId], ...]
// sets.json:    { setId: [releaseDate, serieId], ... }  (TCG Pocket excluded)
// ptcg-sets.json: { tcgdexSetId: pokemontcgIoSetId }  (fallback images)
import { writeFile, readFile, mkdir } from 'node:fs/promises';

const get = async url => {
  for (let i = 0; i < 6; i++) {
    const r = await fetch(url, { signal: AbortSignal.timeout(60000) }).catch(() => ({ ok: false }));
    if (r.ok) return r.json();
    await new Promise(res => setTimeout(res, 1000 * (i + 1)));
  }
  throw new Error('Failed: ' + url);
};

async function pool(items, size, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

const idFromUrl = u => Number(u.split('/').filter(Boolean).pop());

async function buildPokemon() {
  const list = await get('https://pokeapi.co/api/v2/pokemon-species?limit=2000');
  const rows = await pool(list.results, 12, async s => {
    const d = await get(s.url);
    const en = d.names.find(n => n.language.name === 'en')?.name ?? d.name;
    return [d.id, en, idFromUrl(d.evolution_chain.url)];
  });
  return rows.sort((a, b) => a[0] - b[0]);
}

async function buildSets() {
  const sets = await get('https://api.tcgdex.net/v2/en/sets');
  const out = {};
  await pool(sets, 12, async s => {
    const d = await get(`https://api.tcgdex.net/v2/en/sets/${encodeURIComponent(s.id)}`);
    const serie = d.serie?.id ?? '';
    if (serie === 'tcgp') return; // TCG Pocket (digital game)
    out[s.id] = [d.releaseDate ?? '', serie, d.abbreviation?.official ?? '']; // abbreviation: Limitless images
  });
  return out;
}

// Fallback images: TCGdex set id -> pokemontcg.io set id, matched by set name.
// Sets whose names differ too much between the two APIs are mapped by hand.
const PTCG_OVERRIDES = { hgss1: 'hgss1', svp: 'svp', sve: 'sve', rc: 'bw11', '30th': 'me55', '30th-c': 'me55c' };
const normName = s => s.toLowerCase().replace(/&/g, 'and')
  .replace(/pokémon|pokemon|\bset\b|black star|promos?|[^a-z0-9]/g, '');

async function buildPtcgMap(kept) {
  const [td, pt] = await Promise.all([
    get('https://api.tcgdex.net/v2/en/sets'),
    get('https://api.pokemontcg.io/v2/sets?pageSize=250').then(r => r.data),
  ]);
  const map = {};
  for (const s of td) {
    if (!kept[s.id]) continue;
    const m = pt.filter(p => normName(p.name) === normName(s.name));
    if (m.length === 1) map[s.id] = m[0].id;
  }
  return Object.assign(map, PTCG_OVERRIDES);
}

// `node tools/build-data.mjs ptcg` rebuilds only ptcg-sets.json.
await mkdir('data', { recursive: true });
let sets;
if (process.argv[2] === 'ptcg') {
  sets = JSON.parse(await readFile('data/sets.json', 'utf8'));
} else if (process.argv[2] === 'sets') {
  // `node tools/build-data.mjs sets` rebuilds only sets.json (new sets), then the ptcg table.
  sets = await buildSets();
  await writeFile('data/sets.json', JSON.stringify(sets));
  console.log(`sets: ${Object.keys(sets).length}`);
} else {
  const [pokemon, s] = await Promise.all([buildPokemon(), buildSets()]);
  sets = s;
  await writeFile('data/pokemon.json', JSON.stringify(pokemon));
  await writeFile('data/sets.json', JSON.stringify(sets));
  console.log(`pokemon: ${pokemon.length}, sets: ${Object.keys(sets).length}`);
}
const ptcg = await buildPtcgMap(sets);
await writeFile('data/ptcg-sets.json', JSON.stringify(ptcg));
console.log(`ptcg set matches: ${Object.keys(ptcg).length}`);
