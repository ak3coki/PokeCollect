// Vendeurs (after tools/ebay.mjs, collection Action): per-seller figures from the listings read by this collection run
// (no extra eBay call) -> data/sellers.bin, encrypted with EBAY_DATA_KEY (repository public). No listing is kept:
// only numbers per seller and per day (js/seller-stats.js), 30 days. Kept only for useful sellers (20 sure listings or
// more, or 3 of my missing versions or more) and my favourites; the others are forgotten at each run.
// Reference: TCGplayer 30-day median of the version read in the title (data/ref-stats.json), reliable ones only
// (not "fragile"), x the condition's coefficient (not said: LP). My missing versions: cards synced by the app (KV
// "missing", read with KV_ID; without it, missing counts stay 0).
// Logs: numbers only; the top 10 is printed masked (V1…V10), never a seller ID.
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { seal, unseal } from '../js/seal.js';
import { setVersionAliases } from '../js/bulba-parse.js';
import { versionHints, versionOf } from '../js/listing-match.js';
import { alertVersion } from '../js/alert-levels.js';
import { eraOf } from '../js/data.js';
import { newAgg, addListing, useful, summarize, rank } from '../js/seller-stats.js';
setVersionAliases(JSON.parse(await readFile('data/version-aliases.json', 'utf8')));

const PASS = process.env.EBAY_DATA_KEY, KV = process.env.KV_ID, OUT = 'data/sellers.bin';
if (!PASS) { console.log('Secret EBAY_DATA_KEY absent : rien à faire.'); process.exit(0); }
const json = (f, d) => readFile(f, 'utf8').then(JSON.parse).catch(() => d);
let missing = null;
if (KV) {
  try {
    missing = JSON.parse(execFileSync('npx', ['-y', 'wrangler@4.172.1', 'kv', 'key', 'get', 'missing', '--namespace-id', KV, '--remote'],
      { cwd: 'worker', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 50e6 }) || 'null');
  } catch { missing = null; }
}
const file = await unseal(await readFile('data/listings.bin'), PASS);
if (!file.sellers) { console.log('Collecte incomplète cette fois : vendeurs non mis à jour.'); process.exit(0); }
const runAt = file.updated, day = runAt.slice(0, 10);
const settings = missing?.settings ?? {}, rate = settings.rate ?? 1.4;
const coefs = settings.coefs ?? { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25, DMG: 0.15 };
const favs = new Set((settings.favSellers ?? []).map(s => String(s).toLowerCase()));
const st = (await json('data/ref-stats.json', { s: {} })).s;
const sets = await json('data/sets.json', {});
const refs = {}; // tcgdex card id -> { normal: "pid|sub", reverse: ... }
for (const f of await readdir('data/tcgcsv').catch(() => [])) {
  const d = await json(`data/tcgcsv/${f}`, null);
  for (const [id, c] of Object.entries(d?.cards ?? {})) if (c.ref) refs[id] = c.ref;
}
const TYPE = { normal: 'normale', holo: 'holo', reverse: 'reverse', firstEdition: '1st Edition' };

const today = {};
for (const x of file.items) {
  if (x.r !== runAt || x.q !== 'S' || x.g || !x.sl) continue;
  const toCad = y => y == null ? null : x.cur === 'USD' ? y * rate : y;
  const total = toCad(x.p) + (toCad(x.s) ?? 0);
  const hints = x.h ?? versionHints(x.t ?? '');
  const ref = refs[x.c] ?? {};
  const vk = versionOf(hints, Object.keys(ref).map(key => ({ key, label: key, custom: false }))).v?.key ?? null;
  const s3 = vk ? st[ref[vk]] : null, coef = coefs[x.k ?? 'LP'] ?? 0.7;
  const refCad = s3 && !s3[2] ? s3[0] / 100 * rate * coef : null;
  const ratio = refCad ? total / refCad : null;
  let mine = false, mineOk = false;
  const card = missing?.cards?.[x.c];
  if (card) {
    const versions = card.v.map(([key, label, custom, miss, usd, k]) => ({ key, label, custom: !!custom, miss: !!miss, usd, k: k ?? null }));
    const v = alertVersion(versionOf(hints, versions), versions);
    if (v && !v.doubt) {
      mine = true;
      const s4 = v.k ? st[v.k] : null;
      const r2 = s4 && !s4[2] ? s4[0] / 100 * rate * coef : v.usd != null ? v.usd * rate * coef : null;
      mineOk = !x.a && r2 != null && total <= r2;
    }
  }
  const setId = x.c.replace(/-[^-]+$/, ''), sv = sets[setId];
  addListing(today[x.sl] ??= newAgg(), { auction: !!x.a, offer: !!x.o, ship: toCad(x.s), ratio, mine, mineOk,
    era: sv ? eraOf(sv[1], sv[0]) : null, type: TYPE[vk] ?? (vk ? 'autre' : null) });
}
for (const [id, meta] of Object.entries(file.sellers)) {
  if (!today[id] && !favs.has(id)) continue;
  const a = today[id] ??= newAgg();
  a.n = meta.n; if (meta.fb != null) a.fb = meta.fb; if (meta.fs != null) a.fs = meta.fs;
}
const keep = Object.fromEntries(Object.entries(today).filter(([id, a]) => useful(a) || favs.has(id)));

const prev = await readFile(OUT).then(b => unseal(b, PASS)).catch(() => ({ days: {} }));
const since = new Date(Date.parse(runAt) - 30 * 864e5).toISOString().slice(0, 10);
const days = {};
for (const [d, m] of Object.entries(prev.days ?? {})) {
  if (d < since || d === day) continue;
  const kept = Object.fromEntries(Object.entries(m).filter(([id]) => keep[id])); // others forgotten
  if (Object.keys(kept).length) days[d] = kept;
}
days[day] = keep;
await writeFile(OUT, await seal({ updated: runAt, days }, PASS));
console.log(`Vendeurs : ${Object.keys(file.sellers).length} vus, ${Object.keys(today).length} avec des annonces reconnues, ${Object.keys(keep).length} gardés (${[...favs].filter(id => keep[id]).length} favoris), ${Object.keys(days).length} jour(s).`
  + (missing ? '' : ' Cartes de l’app non lues : manquantes à 0.'));
const top = rank(Object.keys(keep).map(id => summarize(days, id)).filter(Boolean)).slice(0, 10);
const pct = v => v == null ? '–' : Math.round(v) + ' %';
top.forEach((s, i) => console.log(`V${i + 1} : ${s.n} annonces Pokémon, ${s.s} reconnues, ${s.m} manquantes (${s.mo} ≤ réf.) · `
  + (s.enough ? `ratio médian ${s.median.toFixed(2)}, ${pct(s.under)} sous la réf., ${pct(s.under25)} à −25 % ou plus` : `pas assez de données (${s.r} réf. fiables)`)
  + ` · ${s.top ? `${s.top.era} ${s.top.type} ${pct(s.top.pct)}` : '–'} · achat immédiat ${pct(s.fixedPct)}, offres ${pct(s.offerPct)}`
  + ` · port médian ${s.ship != null ? s.ship + ' $' : '–'} · feedback ${s.fb != null ? s.fb + ' %' : '–'}${s.good ? ' · ✅ bon vendeur' : ''}`));
