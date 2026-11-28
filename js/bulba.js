// Bulbapedia catalogue in the app: a refreshed copy (Cache Storage) wins over the file
// shipped with the app (data/bulba/<dexId>.json). Refresh = rebuilt in the browser.
import { BULBA_API } from './bulba-parse.js'; // version aliases are loaded by collection.js
import { buildCatalogue } from './bulba-build.js';
import { getPokemon } from './data.js';

const CACHE = 'pokecollect-bulba-v1';
const localUrl = dexId => `https://cache.local/bulba-${dexId}`;
const memory = new Map();

export async function loadBulba(dexId) {
  if (memory.has(dexId)) return memory.get(dexId);
  let data = null;
  try {
    const hit = await (await caches.open(CACHE)).match(localUrl(dexId));
    if (hit) data = await hit.json();
  } catch { /* no Cache Storage */ }
  if (!data) {
    try {
      const r = await fetch(new URL(`../data/bulba/${dexId}.json`, import.meta.url));
      if (r.ok) data = await r.json();
    } catch { /* offline and never loaded */ }
  }
  memory.set(dexId, data);
  return data;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
let last = 0;
async function bulba(params) {
  for (let i = 0; ; i++) {
    await sleep(Math.max(0, last + 1000 - Date.now())); last = Date.now(); // one request per second
    try {
      const r = await fetch(`${BULBA_API}?${new URLSearchParams({ format: 'json', formatversion: 2, origin: '*', ...params })}`);
      if (!r.ok) throw new Error(r.status);
      return await r.json();
    } catch (e) { if (i > 2) throw e; await sleep(3000); }
  }
}
async function tcgdex(path) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`https://api.tcgdex.net/v2/en/${path}`);
      if (!r.ok) throw new Error(r.status);
      return await r.json();
    } catch (e) { if (i > 3) throw e; await sleep(2000); }
  }
}

// Rebuilds the catalogue from Bulbapedia (about one minute) and keeps it on this device.
export async function refreshBulba(dexId, onProgress) {
  const [sets, aliases, known, manual] = await Promise.all([
    tcgdex('sets'),
    fetch(new URL('../data/bulba-sets.json', import.meta.url)).then(r => r.json()).catch(() => ({})),
    fetch(new URL('../data/sets.json', import.meta.url)).then(r => r.json()),
    fetch(new URL('../data/manual-links.json', import.meta.url)).then(r => r.json()).catch(() => ({})),
  ]);
  const data = await buildCatalogue({
    dexId, name: getPokemon(dexId).name, bulba, tcgdex, aliases, manual, onProgress,
    tdSets: sets.filter(s => known[s.id]),
  });
  await (await caches.open(CACHE)).put(localUrl(dexId), new Response(JSON.stringify(data)));
  memory.set(dexId, data);
  return data;
}
