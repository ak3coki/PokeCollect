// Alert funnel of the last 24 h (manual Action "Alert diagnosis"), today's rules vs the rules of 6 Dec (before the
// two alert levels and the strict version reading: old modules extracted by the workflow into /tmp/old).
// Reads data/listings.bin (encrypted, EBAY_DATA_KEY), data/ref-stats.json, the cards synced by the app (KV "missing").
// Public log: numbers only.
// Usage: node tools/alert-diag.mjs <missing.json> [sales30.json] [hours]
import { readFile, readdir } from 'node:fs/promises';
import { unseal } from '../js/seal.js';
import { setVersionAliases } from '../js/bulba-parse.js';
import { versionHints, versionOf, excluded, indexCards, matchCard } from '../js/listing-match.js';
import { levels, versionSales, alertVersion } from '../js/alert-levels.js';
const aliases = JSON.parse(await readFile('data/version-aliases.json', 'utf8'));
setVersionAliases(aliases);
const OLD = '/tmp/old/js/';
const old = await Promise.all([import(OLD + 'bulba-parse.js'), import(OLD + 'listing-match.js')]).catch(() => null);
if (old) old[0].setVersionAliases(JSON.parse(await readFile('/tmp/old/data/version-aliases.json', 'utf8')));

const missing = JSON.parse(await readFile(process.argv[2], 'utf8'));
const auc = new Map();
for (const x of await readFile(process.argv[3] ?? '-', 'utf8').then(JSON.parse).catch(() => [])) (auc.get(x.c) ?? auc.set(x.c, []).get(x.c)).push(x);
const hours = Number(process.argv[4] ?? 24);
const wstate = await readFile(process.argv[5] ?? '-', 'utf8').then(JSON.parse).catch(() => null);
const hitList = [], hitIds = [];
const tcg = {};
for (const f of await readdir('data/tcgcsv')) if (/^\d+\.json$/.test(f)) Object.assign(tcg, JSON.parse(await readFile('data/tcgcsv/' + f, 'utf8')).cards);
const keyOf = (cardId, v) => { const c = tcg[cardId]; if (!c) return null; if (!v.custom) return c.ref?.[v.key] ?? null;
  const t = (c.versions ?? []).find(x => 'b:' + x.sig === v.key); return t?.p && t?.sub ? `${t.p}|${t.sub}` : null; };
const st = JSON.parse(await readFile('data/ref-stats.json', 'utf8')).s;
const file = await unseal(await readFile('data/listings.bin'), process.env.EBAY_DATA_KEY);
const settings = missing.settings ?? {}, coefs = settings.coefs ?? { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25, DMG: 0.15 };
const pct = settings.pct ?? 25, min = settings.min ?? 20, rate = settings.rate ?? 1.4;
console.log(`Réglages synchronisés : seuil ${pct} %, réf. minimum ${min} CA$, « à vérifier » : ${settings.checkGap ?? 10} CA$ d'écart et annonce ≥ ${settings.checkMin ?? 15} CA$, taux ${rate}, heures calmes ${settings.quietFrom ?? 23} h → ${settings.quietTo ?? 7} h (Toronto)`);
console.log(`Cartes avec une version manquante reçues par le Worker : ${Object.keys(missing.cards ?? {}).length} (synchro ${missing.at ?? '?'})`);

const since = new Date(Date.now() - hours * 36e5).toISOString();
const n = {}; const inc = k => { n[k] = (n[k] ?? 0) + 1; };
const why = {}, oldWhy = {}, gaps = [];
const bucket = d => d == null ? 'pas de réf.' : d > 0 ? 'au-dessus de la réf.' : d > -10 ? '0 à 10 % sous' : d > -25 ? '10 à 25 % sous' : d > -50 ? '25 à 50 % sous' : '50 % ou plus sous';
const diffs = {};
for (const x of file.items ?? []) {
  if ((x.f ?? '') < since) continue;
  inc('1 annonces vues');
  if (x.g) { inc('  gradées (ignorées)'); continue; }
  if (x.t && excluded(x.t)) { inc('  exclues (japonais, lots, proxys…)'); continue; }
  const card = missing.cards[x.c];
  if (!x.c) { inc('  carte non reconnue sûre'); continue; }
  inc('2 carte reconnue sûre');
  if (!card) { inc('  carte sans version manquante'); continue; }
  inc('3 carte avec une version manquante');
  const versions = card.v.map(([key, label, custom, miss, usd, k, typed]) => ({ key, label, custom: !!custom, miss: !!miss, usd, k: k ?? keyOf(x.c, { key, custom: !!custom }), typed }));
  const toCad = y => y == null ? 0 : x.cur === 'USD' ? y * rate : y;
  const total = toCad(x.p) + toCad(x.s);
  // Rules of 6 Dec: old version reading, one level (TCGplayer price of the day x condition, % threshold, ref >= min).
  if (old) {
    const ov = old[1].versionOf(old[1].versionHints(x.t ?? ''), versions).v;
    if (ov?.miss && ov.usd != null) {
      const a = old[1].assess({ total, tcg: ov.usd * rate, cond: x.k, coefs, dealPct: pct, auction: false, graded: false, versionKnown: true, maxCAD: null });
      if (a.deal && a.ref >= min) inc('R anciennes règles : alerte');
    }
  }
  const r = versionOf(x.h ?? versionHints(x.t ?? ''), versions);
  if (r.doubt) inc('  version à confirmer');
  else if (!r.v) inc('  version introuvable');
  const v = alertVersion(r, versions);
  if (!v) { inc('  version que j\'ai déjà (ou à confirmer sans manquante)'); continue; }
  inc('4 version manquante');
  if (r.doubt) inc('  …dont à confirmer');
  v.sales = versionSales(v.typed, auc.get(x.c), v.key, versions);
  const L = levels({ v, total, k: x.k, auction: !!x.a }, st, settings, coefs, pct, min);
  if (!L) { inc('  pas de prix et annonce sous le minimum'); continue; }
  const d = L.a?.diff ?? null; diffs[bucket(d)] = (diffs[bucket(d)] ?? 0) + 1;
  if (d != null && d < 0) inc('5 sous la référence');
  if (L.lvl || L.oldOk) hitIds.push(x.id);
  if (L.lvl || L.oldOk) hitList.push(`${L.lvl ?? 'bloquée (règle d’avant oui)'} · ${x.a ? 'enchère' : 'achat immédiat'} · état ${x.k ? (x.ks === 'a' ? 'eBay' : 'titre') : 'absent'} · ${Math.round(-(L.a?.diff ?? 0))} % sous la réf.${wstate ? ` · Worker : ${wstate.sent?.[x.id] || wstate.sent?.['a' + x.id] ? 'notifiée' : wstate.seen?.[x.id] ? 'vue, pas notifiée' : 'jamais vue'}` : ''} · vue la 1re fois il y a ${Math.round((Date.now() - Date.parse(x.f)) / 36e5)} h`);
  if (L.lvl === 'ok') inc('6 alerte « affaire fiable » 🔔');
  else if (L.lvl === 'check') inc('6 alerte « à vérifier » ⚠️');
  else { const w = (L.why ?? '').replace(/CA\$[\d.]+/g, 'X').replace(/\(.*\)/, '').trim(); why[w] = (why[w] ?? 0) + 1; }
  if (L.oldOk) inc('O règle d\'avant (seuils seulement) : alerte');
  if (L.oldOk && !L.lvl) { const w = (L.why ?? '').replace(/CA\$[\d.]+/g, 'X').replace(/\(.*\)/, '').trim(); oldWhy[w] = (oldWhy[w] ?? 0) + 1; }
}
console.log(`\n== Entonnoir eBay, ${hours} dernières heures (annonces encore en ligne ou vues récemment)`);
for (const k of Object.keys(n).sort()) console.log(`${k.replace(/^[0-9RO] /, '')} : ${n[k]}`);
console.log('\nÉcart à la référence (versions manquantes) :');
for (const [k, c] of Object.entries(diffs)) console.log(`   ${k} : ${c}`);
console.log('\nBloquées par :');
for (const [w, c] of Object.entries(why).sort((a, b) => b[1] - a[1])) console.log(`   ${c} × ${w}`);
console.log('\nAlertes de la règle d\'avant bloquées aujourd\'hui par :');
for (const [w, c] of Object.entries(oldWhy).sort((a, b) => b[1] - a[1])) console.log(`   ${c} × ${w}`);
console.log('\nDétail des alertes possibles (sans nom, numéro ni prix) :');
// What the Worker would have seen: creation date at eBay (the Worker only reads listings created since its last
// run) and whether its own matching (alert-cards.json, Pokémon name in the title) finds the card.
const info = new Map();
if (hitIds.length && process.env.EBAY_CLIENT_ID) {
  const r = await fetch('https://api.ebay.com/identity/v1/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded',
    Authorization: 'Basic ' + Buffer.from(`${process.env.EBAY_CLIENT_ID}:${process.env.EBAY_CLIENT_SECRET}`).toString('base64') },
    body: 'grant_type=client_credentials&scope=' + encodeURIComponent('https://api.ebay.com/oauth/api_scope') });
  const tok = r.ok ? (await r.json()).access_token : null;
  const index = JSON.parse(await readFile('data/alert-cards.json', 'utf8')).map(p => ({ n: p.n, idx: indexCards(p.cards) }));
  const codes = {};
  for (let i = 0; tok && i < Math.min(hitIds.length, 30); i++) { // getItem, one call per listing (getItems is refused: 403)
    const g = await fetch(`https://api.ebay.com/buy/browse/v1/item/${encodeURIComponent(`v1|${hitIds[i]}|0`)}`, { headers: { Authorization: `Bearer ${tok}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_CA' } }).catch(() => null);
    codes[g?.status ?? 'réseau'] = (codes[g?.status ?? 'réseau'] ?? 0) + 1;
    const it = g?.ok ? await g.json().catch(() => null) : null;
    await new Promise(res => setTimeout(res, 300));
    if (it) {
      const id = it.legacyItemId ?? String(it.itemId).split('|')[1];
      const low = (it.title ?? '').toLowerCase();
      const p = index.find(x => low.includes(x.n.toLowerCase()));
      const m = p ? matchCard(it.title, p.n, p.idx) : null;
      info.set(id, ` · créée chez eBay il y a ${Math.round((Date.now() - Date.parse(it.itemCreationDate)) / 36e5)} h · matching du Worker : ${!p ? 'nom du Pokémon absent du titre' : m ? 'trouvé' : 'non trouvé'} · ${it.buyingOptions?.join('+')}`);
    }
  }
  console.log(`   (eBay getItem : ${Object.entries(codes).map(([k, c]) => 'HTTP ' + k + ' ×' + c).join(', ')})`);
}
hitList.forEach((h, i) => console.log('   ' + h + (info.get(hitIds[i]) ?? (process.env.EBAY_CLIENT_ID ? ' · plus en ligne' : ''))));
if (!old) console.log('\n(anciens modules absents : rejeu des règles du 6 déc. impossible)');
