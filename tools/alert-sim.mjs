// How many alerts of each level the Worker would have sent over the last 7 days, former rule vs new rules.
// Reads data/listings.bin (encrypted, EBAY_DATA_KEY), data/ref-stats.json and the cards synced by the app (KV
// "missing", fetched by the workflow into a temporary file). Prints numbers only (public logs).
// Approximation: only listings still online or recently seen are in data/listings.bin (sold ones are gone).
// Usage: node tools/alert-sim.mjs <missing.json> [sales30.json]
import { readFile } from 'node:fs/promises';
import { unseal } from '../js/seal.js';
import { setVersionAliases } from '../js/bulba-parse.js';
import { versionHints, versionOf } from '../js/listing-match.js';
import { levels, versionSales } from '../js/alert-levels.js';
setVersionAliases(JSON.parse(await readFile('data/version-aliases.json', 'utf8')));

const missing = JSON.parse(await readFile(process.argv[2], 'utf8'));
// Auction sales caught by the Worker (KV "sales30", optional second file).
const auc = new Map();
const aucList = await readFile(process.argv[3] ?? '-', 'utf8').then(JSON.parse).catch(() => []);
for (const x of Array.isArray(aucList) ? aucList : []) (auc.get(x.c) ?? auc.set(x.c, []).get(x.c)).push(x);
// TCGplayer series of a version when the app has not re-synced yet (older payload without it): data/tcgcsv/.
const tcg = {};
for (const f of await (await import('node:fs/promises')).readdir('data/tcgcsv')) if (/^\d+\.json$/.test(f)) Object.assign(tcg, JSON.parse(await readFile('data/tcgcsv/' + f, 'utf8')).cards);
const keyOf = (cardId, v) => { const c = tcg[cardId]; if (!c) return null; if (!v.custom) return c.ref?.[v.key] ?? null;
  const t = (c.versions ?? []).find(x => 'b:' + x.sig === v.key || x.sig === v.key); return t?.p && t?.sub ? `${t.p}|${t.sub}` : null; };
const st = JSON.parse(await readFile('data/ref-stats.json', 'utf8')).s;
const file = await unseal(await readFile('data/listings.bin'), process.env.EBAY_DATA_KEY);
const settings = missing.settings ?? {}, coefs = settings.coefs ?? { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25, DMG: 0.15 };
const pct = settings.pct ?? 25, min = settings.min ?? 20, rate = settings.rate ?? 1.4;
const since = new Date(Date.now() - 7 * 864e5).toISOString();
const n = { listings: 0, mine: 0, old: 0, ok: 0, check: 0, blocked: 0, oldAlsoNew: 0, newOnly: 0, tooGood: 0, tooGoodSmall: 0, ebay: 0, ebaySent: 0 };
const why = {};
for (const x of file.items ?? []) {
  if ((x.f ?? '') < since || x.g) continue;
  n.listings++;
  const card = missing.cards[x.c];
  if (!card) continue;
  const versions = card.v.map(([key, label, custom, miss, usd, k, typed]) => ({ key, label, custom: !!custom, miss: !!miss, usd, k: k ?? keyOf(x.c, { key, custom: !!custom }), typed }));
  const { v } = versionOf(x.h ?? versionHints(x.t ?? ''), versions);
  if (!v || !v.miss) continue;
  v.sales = versionSales(v.typed, auc.get(x.c), v.key, versions);
  n.mine++;
  const toCad = y => y == null ? 0 : x.cur === 'USD' ? y * rate : y;
  const e = { v, total: toCad(x.p) + toCad(x.s), k: x.k, auction: !!x.a };
  const L = levels(e, st, settings, coefs, pct, min);
  if (!L) continue;
  if (L.tooGood) n.tooGood++;
  if (L.ebay) { n.ebay++; if (L.lvl) n.ebaySent++; }
  if (!L.lvl && L.a?.suspect) n.tooGoodSmall++;
  if (L.oldOk) n.old++;
  if (L.lvl === 'ok') n.ok++;
  if (L.lvl === 'check') n.check++;
  if (L.oldOk && L.lvl) n.oldAlsoNew++;
  if (!L.oldOk && L.lvl) n.newOnly++;
  if (L.oldOk && !L.lvl) { n.blocked++; const w = (L.why ?? '').replace(/CA\$[\d.]+/g, '').replace(/\(.*\)/, '').trim(); why[w] = (why[w] ?? 0) + 1; }
}
console.log(`Annonces vues ces 7 jours (non gradées) : ${n.listings}, dont ${n.mine} sur une version qui me manque`);
console.log(`Ancienne règle : ${n.old} alertes`);
console.log(`Nouvelles règles : ${n.ok} « affaire fiable », ${n.check} « à vérifier » (dont ${n.newOnly} que l'ancienne règle n'envoyait pas)`);
console.log(`Bloquées (ancienne règle oui, nouvelle non) : ${n.blocked}`);
for (const [w, c] of Object.entries(why)) console.log(`  ${c} × ${w}`);
console.log(`« Trop beau » (80 % ou plus sous la réf.) envoyées en « à vérifier » : ${n.tooGood} (comptées dans « à vérifier » ci-dessus) ; encore ignorées car sous le minimum : ${n.tooGoodSmall}`);
console.log(`Jugées sur les ventes eBay (3 ou plus en 30 jours) : ${n.ebay} annonces, dont ${n.ebaySent} alertes ; ventes d'enchères connues : ${[...auc.values()].reduce((s, l) => s + l.length, 0)}`);
