// Listings found late (collection Action, after tools/ebay.mjs): listings seen for the first time by this collection
// run, often listed days ago, that the Worker never saw (it only reads listings created since its last run).
// Same rules as the Worker (js/alert-levels.js, strict version reading, cards synced by the app), sure matches only,
// fixed price only, not graded. Left in the Worker's storage (key "late-alerts"); the Worker sends each one once and
// never an already notified listing. Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, KV_ID, EBAY_DATA_KEY.
// Logs: numbers only.
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { unseal } from '../js/seal.js';
import { setVersionAliases } from '../js/bulba-parse.js';
import { versionHints, versionOf, excluded } from '../js/listing-match.js';
import { levels, versionSales, alertVersion } from '../js/alert-levels.js';
setVersionAliases(JSON.parse(await readFile('data/version-aliases.json', 'utf8')));

const PASS = process.env.EBAY_DATA_KEY, KV = process.env.KV_ID, MAX = 10;
if (!PASS || !KV) { console.log('Secret EBAY_DATA_KEY ou stockage du Worker absent : rien à faire.'); process.exit(0); }
const wrangler = (...a) => execFileSync('npx', ['-y', 'wrangler@4.172.1', 'kv', ...a, '--namespace-id', KV, '--remote'],
  { cwd: 'worker', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 50e6 });
const kv = (k, d) => { try { return JSON.parse(wrangler('key', 'get', k) || 'null') ?? d; } catch { return d; } };

const file = await unseal(await readFile('data/listings.bin'), PASS);
const runAt = file.updated;
const fresh = (file.items ?? []).filter(x => x.f === runAt && x.r === runAt && !x.a && !x.g && x.q === 'S' && !excluded(x.t ?? ''));
const missing = kv('missing', null);
if (!missing?.cards) { console.log('Cartes de l’app pas encore synchronisées : rien à faire.'); process.exit(0); }
const auc = new Map();
for (const x of kv('sales30', [])) (auc.get(x.c) ?? auc.set(x.c, []).get(x.c)).push(x);
const st = JSON.parse(await readFile('data/ref-stats.json', 'utf8')).s;
const settings = missing.settings ?? {}, coefs = settings.coefs ?? { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25, DMG: 0.15 };
const pct = settings.pct ?? 25, min = settings.min ?? 20, rate = settings.rate ?? 1.4;

const out = [];
for (const x of fresh) {
  const card = missing.cards[x.c];
  if (!card) continue;
  const versions = card.v.map(([key, label, custom, miss, usd, k, typed]) => ({ key, label, custom: !!custom, miss: !!miss, usd, k: k ?? null, typed }));
  const v = alertVersion(versionOf(x.h ?? versionHints(x.t ?? ''), versions), versions);
  if (!v) continue;
  v.sales = versionSales(v.typed, auc.get(x.c), v.key, versions);
  const toCad = y => y == null ? 0 : x.cur === 'USD' ? y * rate : y;
  const e = { v, total: toCad(x.p) + toCad(x.s), k: x.k };
  const L = levels(e, st, settings, coefs, pct, min);
  if (!L?.lvl) continue;
  out.push({ id: String(x.id), t: Date.now(),
    e: { cardName: card.name, v: { label: v.label, custom: v.custom }, k: x.k ?? null, ks: x.ks ?? null, total: Math.round(e.total * 100) / 100,
      shipKnown: x.s != null, offer: !!x.o, img: x.i ?? null },
    L: { lvl: L.lvl, noRef: !!L.noRef, tooGood: !!L.tooGood, a: { diff: L.a?.diff ?? null, ref: L.a?.ref ?? null }, src: L.src } });
}
console.log(`Annonces trouvées en retard : ${fresh.length} nouvelles pour la collecte, ${out.length} passent les règles des alertes.`);
if (!out.length) process.exit(0);
// Merge with the ones the Worker has not taken yet (one per listing), at most MAX this run.
const pending = kv('late-alerts', []);
const ids = new Set(pending.map(a => a.id));
const merged = [...pending, ...out.filter(a => !ids.has(a.id)).slice(0, MAX)].slice(-40);
await writeFile('tools/.cache/late-alerts.json', JSON.stringify(merged));
try { wrangler('key', 'put', 'late-alerts', '--path', '../tools/.cache/late-alerts.json'); console.log(`Déposées pour le Worker : ${merged.length - pending.length}.`); }
catch { console.log('::warning::Alertes trouvées en retard non déposées pour le Worker.'); }
