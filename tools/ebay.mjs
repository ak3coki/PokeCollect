// eBay listings in Canada for the tracked Pokémon -> data/listings.bin (read by the "Annonces" tab).
// The file is encrypted (AES-GCM, js/seal.js) with the password in the GitHub secret EBAY_DATA_KEY: the repository
// is public, eBay content is not redistributed. Without that secret nothing is written.
// Only what the tab shows is kept (no URL: rebuilt from the item number), ended listings removed. Seller ID (sl) and,
// per seller, the number of Pokémon listings read and the eBay feedback (file key "sellers"): only inside the encrypted
// file (Vendeurs, js/sellers.js, tools/sellers.mjs), never printed.
// eBay Browse API, item_summary/search, marketplace EBAY_CA, application token (OAuth client credentials).
// Keys come only from the environment (GitHub secrets EBAY_CLIENT_ID / EBAY_CLIENT_SECRET): never written,
// never printed. Calls per run: 1 token + 1 to 5 searches per Pokémon (eBay default quota: 5,000 calls a day).
// If eBay fails, existing listings are kept (each for at most 6 hours after it was last read).
// Usage: node tools/ebay.mjs [--only 255,4] [--fixture file.json]   (fixture = saved search results, no network)
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { seal, unseal } from '../js/seal.js';
import { indexCards, matchCard, excluded, gradeOf, versionHints, conditionFromApi, conditionFromTitle } from './ebay-match.mjs';

const OUT = 'data/listings.bin';
const PASS = process.env.EBAY_DATA_KEY || null;
const CATEGORY = '183454'; // CCG Individual Cards
const PER_POKEMON = 1000; // 200 per call, so at most 5 calls per Pokémon
const UA = 'PokeCollect-personal/1.0 (personal card collection tracker)';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };

const names = new Map(JSON.parse(await readFile('data/pokemon.json', 'utf8')).map(([id, n]) => [id, n]));
let tracked = JSON.parse(await readFile('data/tracked.json', 'utf8'));
if (arg('--only')) tracked = arg('--only').split(',').map(Number);
const fixture = arg('--fixture') ? JSON.parse(await readFile(arg('--fixture'), 'utf8')) : null;

let old = { items: [] };
if (PASS) {
  const sealed = await readFile(OUT).catch(() => null);
  if (sealed) old = await unseal(sealed, PASS).catch(() => { console.log('Ancien fichier illisible (mot de passe changé ?) : on repart de zéro.'); return old; });
}
// GitHub's schedule is unreliable (runs skipped for hours): it tries every hour, and an attempt less than
// 2 h 30 after the last update stops here, without any eBay call. Manual runs and the Worker's trigger always run.
if ((process.env.GITHUB_EVENT_NAME === 'schedule' || process.env.IF_STALE === 'true') && old.updated && Date.now() - Date.parse(old.updated) < 150 * 60000) {
  console.log(`Dernière mise à jour il y a ${Math.round((Date.now() - Date.parse(old.updated)) / 60000)} min : rien à faire.`);
  if (process.env.GITHUB_OUTPUT) await import('node:fs').then(fs => fs.appendFileSync(process.env.GITHUB_OUTPUT, 'skip=true\n'));
  process.exit(0);
}
let calls = 0;

async function token() {
  const id = process.env.EBAY_CLIENT_ID, secret = process.env.EBAY_CLIENT_SECRET;
  if (!id || !secret) return null;
  calls++;
  const r = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'), 'User-Agent': UA },
    body: 'grant_type=client_credentials&scope=' + encodeURIComponent('https://api.ebay.com/oauth/api_scope'),
    signal: AbortSignal.timeout(30000),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error(`jeton refusé (HTTP ${r.status}${d.error ? ', ' + d.error : ''})`);
  return d.access_token;
}

// Search: all listings (up to 5 pages), then auctions only sorted by the nearest end (1 page), so auctions ending
// soon are never missed.
async function search(tok, name) {
  if (fixture) return fixture[name] ?? [];
  const all = await pages(tok, name, 'FIXED_PRICE|AUCTION', null, 5);
  const ending = await pages(tok, name, 'AUCTION', 'endingSoonest', 1);
  return [...all, ...ending];
}

async function pages(tok, name, options, sort, maxPages) {
  const q = new URLSearchParams({
    q: `${name} pokemon card`, category_ids: CATEGORY, limit: '200',
    filter: `itemLocationCountry:CA,deliveryCountry:CA,buyingOptions:{${options}}`,
  });
  if (sort) q.set('sort', sort);
  let url = `https://api.ebay.com/buy/browse/v1/item_summary/search?${q}`;
  const items = [];
  for (let page = 0; url && page < maxPages && items.length < PER_POKEMON; page++) {
    calls++;
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${tok}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_CA',
        'X-EBAY-C-ENDUSERCTX': 'contextualLocation=' + encodeURIComponent('country=CA'), 'User-Agent': UA },
      signal: AbortSignal.timeout(30000),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`recherche refusée (HTTP ${r.status}${d.errors?.[0]?.message ? ', ' + d.errors[0].message : ''})`);
    if (page === 0) console.log(`  ${d.total ?? 0} annonces au total chez eBay${sort ? ' (enchères, fin la plus proche)' : ''}`);
    items.push(...(d.itemSummaries ?? []));
    url = d.next ?? null;
    await sleep(500);
  }
  return items.slice(0, PER_POKEMON);
}

// eBay picture "https://i.ebayimg.com/images/g/<key>/s-l1600.jpg" -> "<key>" (the app rebuilds a small one).
const img = u => u ? u.match(/^https:\/\/i\.ebayimg\.com\/images\/g\/([^/]+)\/s-l\d+\.(?:jpg|jpeg|png|webp)$/i)?.[1] ?? u : null;
const money = m => m && m.value != null ? { v: Math.round(Number(m.value) * 100) / 100, c: m.currency } : null;

// One eBay item summary -> compact listing, or null when it is not one of this Pokémon's cards.
function toListing(it, dexId, name, index, prev, now) {
  const title = it.title ?? '';
  if (excluded(title)) return null;
  const m = matchCard(title, name, index);
  if (!m) return null;
  const auction = (it.buyingOptions ?? []).includes('AUCTION') && !(it.buyingOptions ?? []).includes('FIXED_PRICE');
  const price = money(auction ? (it.currentBidPrice ?? it.price) : it.price);
  if (!price) return null;
  const ship = it.shippingOptions?.[0]?.shippingCost;
  const sh = money(ship);
  const id = it.legacyItemId ?? String(it.itemId).split('|')[1] ?? it.itemId;
  const before = prev.get(id);
  // Condition: eBay's (read once by getItem, kept while the listing exists) > title.
  const cond = before?.ck ? (before.k ? { k: before.k, src: before.ks } : null)
    : conditionFromApi(it.conditionDescriptors) ?? conditionFromTitle(title);
  return {
    id, d: dexId, c: m.id, q: m.q, t: title.slice(0, 120), i: img(it.image?.imageUrl ?? it.thumbnailImages?.[0]?.imageUrl),
    p: price.v, s: sh ? sh.v : null, cur: price.c, a: auction ? 1 : 0, e: it.itemEndDate ?? null,
    g: gradeOf(title), h: versionHints(title), f: before?.f ?? now, r: now, sl: (it.seller?.username ?? '').toLowerCase() || null,
    k: cond?.k ?? null, ks: cond?.src ?? null, ...((it.buyingOptions ?? []).includes('BEST_OFFER') ? { o: 1 } : {}), ...(before?.ck ? { ck: 1 } : {}),
    // Auctions: number of bids (when eBay gives it) and since when this bid amount is seen (precision: one update).
    ...(auction ? { b: it.bidCount ?? null, bt: before && before.p === price.v && before.bt ? before.bt : now } : {}),
  };
}

const now = new Date().toISOString();

// --probe: how many listings would need eBay's structured condition, and does getItems (20 listings per call)
// give it? Numbers only in the logs. Writes nothing.
if (process.argv.includes('--probe')) {
  const tok = await token();
  const fixed = old.items.filter(x => !x.a && !x.g);
  console.log(`Annonces : ${old.items.length}, achat immédiat non gradées : ${fixed.length} (${fixed.filter(x => !x.k).length} sans état dans le titre) -> ${Math.ceil(fixed.length / 20)} appels getItems`);
  const ids = fixed.slice(0, 20).map(x => `v1|${x.id}|0`).join(',');
  const r = await fetch(`https://api.ebay.com/buy/browse/v1/item/?item_ids=${encodeURIComponent(ids)}`, {
    headers: { Authorization: `Bearer ${tok}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_CA', 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
  const d = await r.json().catch(() => ({}));
  const items = d.items ?? [];
  console.log(`getItems : HTTP ${r.status}, ${items.length} annonces reçues sur 20${d.errors?.[0] ? ', erreur ' + d.errors[0].errorId + ' ' + d.errors[0].message : ''}`);
  const names = new Map();
  for (const it of items) for (const c of it.conditionDescriptors ?? []) names.set(c.name, (names.get(c.name) ?? 0) + 1);
  console.log(`  avec descripteurs d'état : ${items.filter(it => it.conditionDescriptors?.length).length}, conditionId : ${[...new Set(items.map(it => it.conditionId))].join(',')}`);
  console.log(`  noms de descripteurs : ${[...names].map(([n, c]) => n + ' x' + c).join(', ') || 'aucun'}`);
  console.log(`  valeurs (40001) : ${items.flatMap(it => (it.conditionDescriptors ?? []).filter(c => c.name === '40001').flatMap(c => (c.values ?? []).map(v => v.content))).join(',') || 'aucune'}`);
  // getItem: one listing per call.
  let withDesc = 0; const vals = [];
  for (const x of fixed.slice(0, 5)) {
    const g = await fetch(`https://api.ebay.com/buy/browse/v1/item/${encodeURIComponent(`v1|${x.id}|0`)}`, {
      headers: { Authorization: `Bearer ${tok}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_CA', 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
    const it = await g.json().catch(() => ({}));
    if (it.conditionDescriptors?.length) withDesc++;
    vals.push(`HTTP ${g.status} ${it.conditionId ?? ''} [${(it.conditionDescriptors ?? []).map(c => c.name + '=' + (c.values ?? []).map(v => v.content).join('/')).join(' ')}] titre:${x.k ?? '?'}`);
    await sleep(300);
  }
  console.log(`getItem (1 par appel) : ${withDesc}/5 avec descripteurs`);
  for (const v of vals) console.log('  ' + v);
  process.exit(0);
}
const prev = new Map(old.items.map(x => [x.id, x]));
let tok = null;
try { tok = fixture ? 'fixture' : await token(); }
catch (e) { console.log(`::warning::eBay : ${e.message}. Annonces existantes gardées.`); process.exit(0); }
if (!tok) { console.log('Clés eBay absentes (EBAY_CLIENT_ID / EBAY_CLIENT_SECRET) : rien à faire.'); process.exit(0); }

const fresh = new Map(), done = new Set(), errors = [];
const sellerMeta = {}; // seller -> { n: Pokémon listings read (all, recognised or not), fb: feedback %, fs: feedback score }
const seenRaw = new Set();
for (const dexId of tracked) {
  const name = names.get(dexId);
  const cat = await readFile(`data/bulba/${dexId}.json`, 'utf8').then(JSON.parse).catch(() => null);
  if (!name || !cat) continue;
  const index = indexCards(cat.cards);
  console.log(`${name} :`);
  try {
    const found = await search(tok, name);
    let kept = 0, sure = 0;
    for (const it of found) {
      const sid = (it.seller?.username ?? '').toLowerCase(), rid = it.itemId;
      if (sid && !seenRaw.has(rid)) {
        seenRaw.add(rid);
        const m = sellerMeta[sid] ??= { n: 0 };
        m.n++;
        if (it.seller.feedbackPercentage != null) m.fb = Number(it.seller.feedbackPercentage);
        if (it.seller.feedbackScore != null) m.fs = Number(it.seller.feedbackScore);
      }
      const l = toListing(it, dexId, name, index, prev, now);
      if (!l || fresh.has(l.id)) continue;
      fresh.set(l.id, l); kept++; if (l.q === 'S') sure++;
    }
    done.add(dexId);
    console.log(`  ${found.length} lues, ${kept} gardées (${sure} sûres, ${kept - sure} probables)`);
    // Test run (--only): counts and 5 examples, card + level + listing number only (no eBay text in the public logs).
    if (arg('--only')) {
      const mine = [...fresh.values()].filter(x => x.d === dexId), n = f => mine.filter(f).length;
      console.log(`  état : ${n(x => x.ks === 'a')} par l'API, ${n(x => x.ks === 't')} par le titre, ${n(x => !x.k)} non précisé`
        + ` (descripteurs d'état présents dans ${found.filter(it => it.conditionDescriptors?.length).length} résultats eBay)`);
      console.log(`  enchères : ${n(x => x.a)}, dont ${n(x => x.a && x.b != null)} avec le nombre d'enchères`);
      for (const l of mine.filter(x => x.k || x.a).slice(0, 5))
        console.log(`  exemple : ${l.c} · ${l.q === 'S' ? 'Sûr' : 'Probable'} · état ${l.k ?? '?'} (${l.ks ?? '-'})${l.a ? ` · enchère, ${l.b ?? '?'} mises` : ''} · https://www.ebay.ca/itm/${l.id}`);
    }
  } catch (e) {
    errors.push(`${name}: ${e.message}`);
    console.log(`::warning::${name} : ${e.message}. Ses annonces existantes sont gardées.`);
  }
}

// Pokémon not searched this time (error, or --only) keep their listings for at most 6 hours after they were last
// read from eBay (eBay API License: listings shown at most 6 hours old). Ended listings are removed.
const stale = new Date(Date.now() - 6 * 3600e3).toISOString();
const items = [...fresh.values(), ...old.items.filter(x => !done.has(x.d) && !fresh.has(x.id) && (x.r ?? '') > stale)]
  .filter(x => !x.e || x.e > now);
if (!done.size) { console.log('::warning::Aucune recherche réussie : fichier inchangé.'); process.exit(0); }

// eBay's structured condition (getItem, one listing per call) only for buy-it-now raw cards whose title gives no
// condition, newest first, at most GET_ITEM_MAX per update. Read once per listing (ck = checked).
const GET_ITEM_MAX = 100;
const searchCalls = calls;
const todo = items.filter(x => !x.a && !x.g && !x.k && !x.ck).sort((a, b) => b.f.localeCompare(a.f));
let read = 0, found = 0;
for (const x of fixture ? [] : todo.slice(0, GET_ITEM_MAX)) {
  calls++;
  const r = await fetch(`https://api.ebay.com/buy/browse/v1/item/${encodeURIComponent(`v1|${x.id}|0`)}`, {
    headers: { Authorization: `Bearer ${tok}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_CA', 'User-Agent': UA }, signal: AbortSignal.timeout(30000),
  }).catch(() => null);
  if (!r || (!r.ok && r.status !== 404)) { console.log(`::warning::getItem : HTTP ${r?.status ?? 'réseau'}, arrêt pour cette fois.`); break; }
  const it = await r.json().catch(() => ({}));
  x.ck = 1; read++;
  const c = r.ok ? conditionFromApi(it.conditionDescriptors) : null;
  if (c) { x.k = c.k; x.ks = 'a'; found++; }
  await sleep(200);
}
const left = todo.length - read;
console.log(`État : ${todo.length} annonces (achat immédiat, non gradées) sans état dans le titre à lire chez eBay ; ${read} lues cette fois (${found} avec un état), ${left} restantes`
  + (left ? ` (≈ ${Math.ceil(left / GET_ITEM_MAX / 8 * 10) / 10} jour(s) à 8 mises à jour par jour)` : '') + '.');
console.log(`Appels eBay : ${searchCalls} recherche + ${calls - searchCalls} getItem = ${calls} pour cette mise à jour (≈ ${calls * 8} par jour à ce rythme).`);
// Auctions for the Worker to read just before they end (sale prices, js/auction-sales.js): sure card, raw, ending in
// the next 8 hours. Sent to the Worker's storage by tools/sales-sync.mjs (never published).
const horizon = new Date(Date.now() + 8 * 3600e3).toISOString();
const watch = items.filter(x => x.a && !x.g && x.q === 'S' && x.e && x.e > now && x.e < horizon).map(x => ({ i: x.id, e: x.e, c: x.c, h: x.h, k: x.k }));
await mkdir('tools/.cache', { recursive: true });
await writeFile('tools/.cache/watch.json', JSON.stringify(watch));
console.log(`Enchères canadiennes à surveiller (fin dans moins de 8 h) : ${watch.length}.`);
if (!PASS) { console.log(`::warning::Secret EBAY_DATA_KEY absent : rien n'est enregistré (${calls} appels eBay utilisés).`); process.exit(0); }
const bytes = await seal({ updated: now, calls, items, sellers: done.size === tracked.length ? sellerMeta : null }, PASS);
await writeFile(OUT, bytes);
console.log(`${items.length} annonces enregistrées (chiffrées, ${Math.round(bytes.length / 1024)} Ko), ${calls} appels eBay utilisés.`);
