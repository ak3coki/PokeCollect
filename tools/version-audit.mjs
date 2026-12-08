// Version audit (December 2026): current matching vs the strict rules of js/version-rules.js, replayed on
//   - eBay listings online now (data/listings.bin, encrypted),
//   - alerts sent in the last 30 days (ids from the Worker state, titles re-read with eBay getItems when still online),
//   - Boutiques offers (data/shops.bin, encrypted),
//   - auction sales caught (KV "sales30": words only, no title kept).
// Also counts the TCGplayer price fix: a "Shadowless" version priced with the 1st Edition price.
// Public log: numbers, and a few examples rewritten without Pokémon name, number, price or eBay text.
// Usage: node tools/version-audit.mjs <state.json> <sales30.json>
import { readFile, readdir } from 'node:fs/promises';
import { unseal } from '../js/seal.js';
import { setVersionAliases } from '../js/bulba-parse.js';
import { versionHints, versionOf, indexCards, matchCard, excluded } from '../js/listing-match.js';
import { readVersion, pickVersion, nonEnglish } from '../js/version-rules.js';
import { findDups } from '../js/version-dups.js';
setVersionAliases(JSON.parse(await readFile('data/version-aliases.json', 'utf8')));

const json = (f, d) => readFile(f, 'utf8').then(JSON.parse).catch(() => d);
const PASS = process.env.EBAY_DATA_KEY;
const sealed = async f => { const b = await readFile(f).catch(() => null); return b && PASS ? unseal(b, PASS).catch(() => null) : null; };

// Versions of every card: TCGplayer (data/tcgcsv) + Bulbapedia (data/bulba), as the app builds them.
const tcg = {}, bulba = {}, setName = {};
for (const f of await readdir('data/tcgcsv').catch(() => [])) if (/^\d+\.json$/.test(f)) Object.assign(tcg, (await json('data/tcgcsv/' + f, {})).cards ?? {});
for (const f of await readdir('data/bulba').catch(() => [])) if (/^\d+\.json$/.test(f)) for (const c of (await json('data/bulba/' + f, {})).cards ?? []) if (c.tcgdexId) { bulba[c.tcgdexId] = c.versions ?? []; setName[c.tcgdexId] = c.set; }
const V = (key, label) => ({ key, label, custom: key.startsWith('b:') });
const LABEL = { normal: 'Normal', holo: 'Holo', reverse: 'Reverse Holo', firstEdition: '1st Edition' };
function versions(id, fixed) {
  const t = tcg[id], out = [], seen = new Set();
  const add = v => { if (!seen.has(v.key)) { seen.add(v.key); out.push(v); } };
  for (const k of Object.keys(t?.base ?? t?.ref ?? {})) add(V(k, LABEL[k] ?? k));
  for (const x of t?.versions ?? []) {
    if (x.sig === 'wcd?') continue;
    add(V('b:' + x.sig, x.name));
    // Fix: a TCGplayer version with "1st Edition" and "Unlimited" prices is two versions.
    if (fixed && x.subs && Object.keys(x.subs).some(s => /1st/i.test(s)) && Object.keys(x.subs).some(s => !/1st/i.test(s))) add(V('b:first+' + x.sig, '1st Edition ' + x.name));
  }
  for (const b of bulba[id] ?? []) add(V('b:' + b.sig, b.name));
  if (!out.length) add(V('normal', 'Normal'));
  return out;
}
// "Shadowless" priced with its 1st Edition price today (TCGplayer sub chosen = 1st Edition).
const firstPriced = (id, key) => { const x = (tcg[id]?.versions ?? []).find(v => 'b:' + v.sig === key); return !!(x?.sub && /1st/i.test(x.sub) && x.subs && Object.keys(x.subs).some(s => !/1st/i.test(s))); };

const FAM = [
  ['WOTC (1st Edition / Shadowless / Unlimited / 1999-2000)', k => /1st|first|shadowless|unlimited|print9900/i.test(k)],
  ['Erreurs et impressions (No e-Reader, WCD, Jumbo)', k => /noereader|wcd|jumbo/i.test(k)],
  ['Holo / non holo / Reverse / motifs', k => /^(?:holo|normal|reverse)$|cosmos|crackedice|masterball|pokeball|tinsel|sheen|crosshatch|sequin|confetti|mirror|ball/i.test(k)],
  ['Tampons et événements', () => true],
];
const famOf = (words, a, b) => { const s = [...words, a ?? '', b ?? ''].join(' '); return FAM.find(([, f]) => s.split(/[\s+:]+/).some(f))[0]; };

const stats = {}, examples = {};
function compare(src, id, title, oldH, extra = '') {
  const S = stats[src] ??= { lus: 0, inchanges: 0, changes: 0, exclusJaponais: 0, shadowlessPrix1st: 0, parFamille: {}, doutes: {} };
  S.lus++;
  if (title && nonEnglish(title) && !excluded(title)) {
    S.exclusJaponais++;
    const code = title.normalize('NFD').toLowerCase().match(/\b(?:sv|s|sm)\d{1,2}[a-z]\b|\/\s*(?:s|sv|sm|xy|bw)-?p\b|\bcp\d\b|\bvmax climax\b|\bvstar universe\b|\bshiny treasure\b|\bterastal festival\b|\bpokemon card game\b/)?.[0];
    S.codes = S.codes ?? {}; S.codes[code] = (S.codes[code] ?? 0) + 1;
    return;
  }
  const vs = versions(id, false), vsNew = versions(id, true);
  const o = versionOf(oldH, vs).v?.key ?? null;
  const nh = title != null ? readVersion(title + extra) : oldH;
  const r = pickVersion(nh, vsNew), n = r.v?.key ?? null;
  if (o && o === n && firstPriced(id, o)) S.shadowlessPrix1st++;
  if (o === n) { S.inchanges++; return; }
  S.changes++;
  const fam = famOf(nh.filter(x => !x.startsWith('?')), o, n);
  S.parFamille[fam] = (S.parFamille[fam] ?? 0) + 1;
  if (!n && r.doubt) S.doutes[r.doubt] = (S.doutes[r.doubt] ?? 0) + 1;
  ex(fam, src, id, nh, o ? lab(vs, o) : 'à confirmer', n ? lab(vsNew, n) : `à confirmer (${r.doubt ?? '?'})`);
}
const lab = (vs, k) => vs.find(v => v.key === k)?.label ?? k;
function ex(fam, src, id, h, a, b) {
  const l = examples[fam] ??= [];
  if (l.filter(e => e.startsWith(src)).length < 3) l.push(`${src} · ${setName[id] ?? tcg[id]?.mass?.match(/\[([^\]]+)\]/)?.[1] ?? 'set ?'} · mots lus : ${h.join(', ') || 'aucun'} · avant : ${a} → après : ${b}`);
}

// 1. eBay listings online now.
const L = await sealed('data/listings.bin');
for (const x of L?.items ?? []) if (x.c && x.t) compare('Annonces eBay', x.c, x.t, x.h ?? versionHints(x.t));

// 2. Boutiques offers (variant printing kept from the stored words).
const S = await sealed('data/shops.bin');
for (const x of S?.items ?? []) if (x.c && x.t) {
  const pr = (x.h ?? []).includes('reverse') ? ' reverse holo' : (x.h ?? []).includes('holo') ? ' holo' : (x.h ?? []).includes('normal') ? ' non holo' : '';
  compare('Boutiques', x.c, x.t, x.h ?? [], pr);
}

// 3. Alerts sent in the last 30 days: titles re-read from eBay when the listing is still online (getItems, 20 per call).
const state = await json(process.argv[2], {}), sentIds = Object.keys(state.sent ?? {});
let tok = null, calls = 0, online = 0;
if (sentIds.length && process.env.EBAY_CLIENT_ID) {
  const r = await fetch('https://api.ebay.com/identity/v1/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded',
    Authorization: 'Basic ' + Buffer.from(`${process.env.EBAY_CLIENT_ID}:${process.env.EBAY_CLIENT_SECRET}`).toString('base64') },
    body: 'grant_type=client_credentials&scope=' + encodeURIComponent('https://api.ebay.com/oauth/api_scope') });
  tok = r.ok ? (await r.json()).access_token : null;
}
const index = (await json('data/alert-cards.json', [])).map(p => ({ n: p.n, idx: indexCards(p.cards) }));
const cardOf = title => { for (const p of index) { const m = matchCard(title, p.n, p.idx); if (m?.q === 'S') return m.id; } return null; };
for (let i = 0; tok && i < sentIds.length && calls < 60; i += 20) {
  calls++;
  const ids = sentIds.slice(i, i + 20).map(id => `v1|${id}|0`).join(',');
  const r = await fetch(`https://api.ebay.com/buy/browse/v1/item/?item_ids=${encodeURIComponent(ids)}`, { headers: { Authorization: `Bearer ${tok}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_CA' } }).catch(() => null);
  const d = r?.ok ? await r.json().catch(() => ({})) : {};
  for (const it of d.items ?? []) { const c = cardOf(it.title ?? ''); if (c) { online++; compare('Alertes 30 j', c, it.title, versionHints(it.title)); } }
  await new Promise(res => setTimeout(res, 300));
}

// 4. Auction sales caught (words only): the version they count for, before and after.
for (const x of await json(process.argv[3], [])) if (x.c) compare('Ventes captées', x.c, null, x.h ?? []);

console.log(`Alertes envoyées sur 30 jours : ${sentIds.length} (titres relus chez eBay : ${online}, ${calls} appels)`);
for (const [src, s] of Object.entries(stats)) {
  console.log(`\n== ${src} : ${s.lus} lues · ${s.changes} changent de version · ${s.inchanges} inchangées · ${s.exclusJaponais} exclues (japonais) · ${s.shadowlessPrix1st} « Shadowless » payées au prix 1st Edition`);
  for (const [f, n] of Object.entries(s.parFamille).sort((a, b) => b[1] - a[1])) console.log(`   ${f} : ${n}`);
  if (s.codes) console.log('   codes japonais trouvés : ' + Object.entries(s.codes).map(([c, n]) => c + ' ×' + n).join(', '));
  for (const [d, n] of Object.entries(s.doutes).sort((a, b) => b[1] - a[1])) console.log(`   → à confirmer (${d}) : ${n}`);
}
console.log('\n== Exemples (sans nom, numéro ni prix)');
for (const [f, l] of Object.entries(examples)) { console.log(`- ${f}`); for (const e of l) console.log(`   ${e}`); }
// Cards whose "Shadowless" version is priced with the 1st Edition price in data/tcgcsv (before the fix).
const wrong = Object.entries(tcg).filter(([id, c]) => (c.versions ?? []).some(v => /shadowless/i.test(v.sig) && firstPriced(id, 'b:' + v.sig)));
console.log(`\nCartes dont la version Shadowless a le prix 1st Edition (données TCGplayer actuelles) : ${wrong.length}`);

// Probable duplicates in the versions of my cards (as the app last synced them): counts + labels only.
const mine = await json(process.argv[4], {});
const dups = {};
for (const c of Object.values(mine.cards ?? {})) for (const d of findDups((c.v ?? []).map(([key, label, custom, , usd, ref]) => ({ key, label, custom: !!custom, usd, ref }))))
  (dups[d.kind] ??= []).push(`« ${d.a} » / « ${d.b} »`);
const nd = Object.entries(dups).filter(([k]) => !k.includes('à confirmer')).reduce((n, [, l]) => n + l.length, 0);
console.log(`
Doublons sûrs dans mes versions (${Object.keys(mine.cards ?? {}).length} cartes) : ${nd}`);
for (const [k, l] of Object.entries(dups)) { console.log(`   ${k} : ${l.length}`); for (const x of [...new Set(l)].slice(0, 8)) console.log(`      ${x}`); }
