// Builds the Bulbapedia catalogue of Pokémon: data/bulba/<dexId>.json
// Usage: node tools/bulba.mjs 255 [258 …]   (add --fresh to ignore the local page cache)
// Polite: one Bulbapedia request per second, pages cached in tools/.cache/.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { BULBA_API, setVersionAliases } from '../js/bulba-parse.js';
import { buildCatalogue } from '../js/bulba-build.js';

const UA = 'PokeCollect-personal/1.0 (personal card collection tracker)';
const fresh = process.argv.includes('--fresh');
const ids = process.argv.slice(2).filter(a => /^\d+$/.test(a)).map(Number);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const json = async f => JSON.parse(await readFile(f, 'utf8'));
await mkdir('tools/.cache', { recursive: true });
await mkdir('data/bulba', { recursive: true });

let last = 0;
async function bulba(params, cacheKey) {
  let key = cacheKey.replace(/[^a-z0-9]+/gi, '_');
  if (key.length > 120) key = key.slice(0, 100) + '_' + createHash('sha1').update(cacheKey).digest('hex').slice(0, 12);
  const file = `tools/.cache/${key}.json`;
  if (!fresh) try { return await json(file); } catch {}
  for (let i = 0; ; i++) {
    await sleep(Math.max(0, last + 1000 - Date.now())); last = Date.now();
    try {
      const r = await fetch(`${BULBA_API}?${new URLSearchParams({ format: 'json', formatversion: 2, ...params })}`,
        { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error(r.status);
      const d = await r.json();
      await writeFile(file, JSON.stringify(d));
      return d;
    } catch (e) { if (i > 3) throw e; await sleep(3000); }
  }
}
async function tcgdex(path) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`https://api.tcgdex.net/v2/en/${path}`, { signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error(r.status);
      return await r.json();
    } catch (e) { if (i > 5) throw e; await sleep(3000); }
  }
}

setVersionAliases(await json('data/version-aliases.json'));
const known = await json('data/sets.json');
const aliases = await json('data/bulba-sets.json').catch(() => ({}));
const manual = await json('data/manual-links.json').catch(() => ({}));
const tdSets = (await tcgdex('sets')).filter(s => known[s.id]);
const pokemon = await json('data/pokemon.json');

for (const dexId of ids) {
  const name = pokemon.find(p => p[0] === dexId)[1];
  try {
    const out = await buildCatalogue({ dexId, name, bulba, tcgdex, tdSets, aliases, manual });
    await writeFile(`data/bulba/${dexId}.json`, JSON.stringify(out, null, 1));
    const c = out.cards;
    console.log(`${name}: ${c.length} impressions anglaises, ${c.filter(x => x.tcgdexId).length} trouvées dans TCGdex, `
      + `${c.reduce((n, x) => n + x.versions.length, 0)} versions spéciales, ${out.toCheck.length} à vérifier`);
  } catch (e) { console.log(`${name}: ${e.message}`); }
}
