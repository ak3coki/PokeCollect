// Regenerates data/pokemon.json and data/sets.json. Run: node tools/build-data.mjs
// pokemon.json: [[dexId, "English name", evolutionChainId], ...]
// sets.json:    { setId: [releaseDate, serieId], ... }  (TCG Pocket excluded)
import { writeFile, mkdir } from 'node:fs/promises';

const get = async url => {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(url);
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
    out[s.id] = [d.releaseDate ?? '', serie];
  });
  return out;
}

await mkdir('data', { recursive: true });
const [pokemon, sets] = await Promise.all([buildPokemon(), buildSets()]);
await writeFile('data/pokemon.json', JSON.stringify(pokemon));
await writeFile('data/sets.json', JSON.stringify(sets));
console.log(`pokemon: ${pokemon.length}, sets: ${Object.keys(sets).length}`);
