// Downloads the TCGplayer Pokémon catalogue (category 3 = English) from tcgcsv.com into tools/.cache/tcgcsv/.
// Follows tcgcsv rules: custom User-Agent, a pause between requests, at most one sync per tcgcsv update
// (checks last-updated.txt first). Never called from the app.
import { readFile, writeFile, mkdir } from 'node:fs/promises';

export const DIR = 'tools/.cache/tcgcsv';
const UA = 'PokeCollect-personal/1.0 (personal card collection tracker)';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(url, type = 'json') {
  for (let i = 0; ; i++) {
    await sleep(150);
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) });
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return type === 'json' ? await r.json() : await r.text();
    } catch (e) { if (i > 3) throw e; await sleep(5000 * (i + 1)); }
  }
}

export const lastUpdated = async () => (await get('https://tcgcsv.com/last-updated.txt', 'text')).trim();

// Returns { updated, groups, fresh } ; fresh = false when the local copy is already up to date.
export async function syncTcgcsv({ force = false, log = console.log } = {}) {
  await mkdir(DIR, { recursive: true });
  const updated = await lastUpdated();
  let meta = {};
  try { meta = JSON.parse(await readFile(`${DIR}/meta.json`, 'utf8')); } catch {}
  if (!force && meta.updated === updated) {
    log(`tcgcsv: already up to date (${updated})`);
    return { updated, groups: JSON.parse(await readFile(`${DIR}/groups.json`, 'utf8')), fresh: false };
  }
  const groups = (await get('https://tcgcsv.com/tcgplayer/3/groups')).results;
  await writeFile(`${DIR}/groups.json`, JSON.stringify(groups));
  let n = 0;
  for (const g of groups) {
    const [products, prices] = [await get(`https://tcgcsv.com/tcgplayer/3/${g.groupId}/products`),
      await get(`https://tcgcsv.com/tcgplayer/3/${g.groupId}/prices`)];
    await writeFile(`${DIR}/${g.groupId}.json`, JSON.stringify({ products: products.results, prices: prices.results }));
    if (++n % 25 === 0) log(`tcgcsv: ${n}/${groups.length} groups`);
  }
  await writeFile(`${DIR}/meta.json`, JSON.stringify({ updated }));
  log(`tcgcsv: ${groups.length} groups downloaded (${updated})`);
  return { updated, groups, fresh: true };
}

export const readGroup = async id => JSON.parse(await readFile(`${DIR}/${id}.json`, 'utf8'));

if (/tcgcsv-fetch.mjs$/.test(process.argv[1] ?? "")) await syncTcgcsv({ force: process.argv.includes("--force") });
