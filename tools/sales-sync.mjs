// Auction sales caught by the Worker <-> collection Action (run after tools/ebay.mjs, GitHub Actions only).
//   1. Sends tools/.cache/watch.json (auctions ending in the next 8 hours) to the Worker's storage, key "watch".
//   2. Reads the Worker's key "sales30" (auction sales of the last 30 days) and merges it into data/sales.bin
//      (encrypted with EBAY_DATA_KEY like the listings; 180 days kept; one sale per eBay item).
// Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, KV_ID (Worker storage) and EBAY_DATA_KEY. Logs: numbers only.
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { seal, unseal } from '../js/seal.js';

const OUT = 'data/sales.bin', PASS = process.env.EBAY_DATA_KEY, KV = process.env.KV_ID;
if (!PASS || !KV) { console.log('Secret EBAY_DATA_KEY ou stockage du Worker absent : rien à faire.'); process.exit(0); }
const wrangler = (...a) => execFileSync('npx', ['-y', 'wrangler@4.172.1', 'kv', ...a, '--namespace-id', KV, '--remote'],
  { cwd: 'worker', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 50e6 });

try {
  const watch = await readFile('tools/.cache/watch.json', 'utf8').catch(() => null);
  if (watch) { wrangler('key', 'put', 'watch', '--path', '../tools/.cache/watch.json'); console.log(`Enchères à surveiller envoyées au Worker : ${JSON.parse(watch).length}.`); }
} catch { console.log('::warning::Liste des enchères à surveiller non envoyée au Worker.'); }

let file = { sales: [] };
const sealed = await readFile(OUT).catch(() => null);
if (sealed) file = await unseal(sealed, PASS).catch(() => { console.log('Ancien fichier des ventes illisible : on repart de zéro.'); return file; });

let list;
try { list = JSON.parse(wrangler('key', 'get', 'sales30') || '[]'); }
catch { console.log('Pas encore de ventes chez le Worker (ou illisibles cette fois).'); process.exit(0); }
const byId = new Map((file.sales ?? []).map(s => [s.i, s]));
let added = 0;
for (const s of Array.isArray(list) ? list : []) {
  if (!s?.i || typeof s.c !== 'string' || !(s.p > 0) || !/^\d{4}-\d\d-\d\d$/.test(s.d ?? '')) continue;
  if (!byId.has(s.i)) added++;
  byId.set(s.i, { i: s.i, c: s.c, h: Array.isArray(s.h) ? s.h : [], k: s.k ?? null, p: s.p, d: s.d, b: s.b ?? null, ...(s.ns ? { ns: 1 } : {}) });
}
const since = new Date(Date.now() - 180 * 864e5).toISOString().slice(0, 10);
const sales = [...byId.values()].filter(s => s.d >= since).sort((a, b) => a.d.localeCompare(b.d));
if (!added && sealed) { console.log(`Ventes d'enchères : rien de nouveau (${sales.length} au total).`); process.exit(0); }
await writeFile(OUT, await seal({ updated: new Date().toISOString(), sales }, PASS));
console.log(`Ventes d'enchères : ${added} nouvelles, ${sales.length} au total sur 180 jours.`);
