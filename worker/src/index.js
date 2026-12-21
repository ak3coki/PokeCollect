// PokeCollect Cloudflare Worker (free plan): eBay alerts every 5 minutes + live "chez ce vendeur" search.
// Same matching rules as the Annonces tab (js/listing-match.js). Secrets (Cloudflare only, never in the repository):
// EBAY_CLIENT_ID, EBAY_CLIENT_SECRET, ALERT_CODE (shared with the app), NTFY_TOPIC (private ntfy subject), NTFY_TOKEN (ntfy.sh account).
// KV "STATE": key "state" (one write per 5-minute run: seen/notified listings, calls of the day, eBay token, quiet
// hours digest), key "missing" (written by the app's "Synchroniser les alertes"), key "seller" (calls of the day for
// the seller search, one write per search). Logs: numbers only (no title, price or seller name).
import { setVersionAliases } from '../../js/bulba-parse.js';
import { indexCards, matchCard, excluded, gradeOf, versionHints, versionOf, conditionFromTitle, conditionFromApi, assess } from '../../js/listing-match.js';
import aliases from '../../data/version-aliases.json';
import { levels, versionSales, alertVersion } from '../../js/alert-levels.js';

setVersionAliases(aliases);

const SITE = 'https://ak3coki.github.io/PokeCollect/';
const ORIGINS = ['https://ak3coki.github.io', 'http://localhost:8765'];
const API = 'https://api.ebay.com/buy/browse/v1';
const UA = 'PokeCollect-personal/1.0 (personal card collection tracker)';
const CAP_ALERTS = 1150;  // eBay calls a day for alerts (new listings ~864, auctions ending ~200, getItem <= 50)
const CAP_TOTAL = 1350;   // all Worker alert + seller calls a day (with the collection Action ~2000 and SALES_DAY: under 3,500)
const SALES_DAY = 100;    // getItem calls a day to read the final bid of Canadian auctions (one auction per call: getItems is refused, 403)
const AUCTION_EVERY = 15; // minutes between two "auctions ending soon" checks (3 calls each, not during quiet hours)
const BACKUP_MAX = 5e6;   // bytes, encrypted collection backup (the Worker cannot read it)
const GET_ITEM_DAY = 50;  // condition read at eBay before an alert, when the title says nothing
const SELLER_SEARCHES_DAY = 40, SELLER_PAGES = 12; // calls per seller search: each group once, then next pages
const DAY_MS = 864e5;

// ---------- small helpers ----------
const today = () => new Date().toISOString().slice(0, 10);
const json = (data, status = 200, origin = '') => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json', ...cors(origin) } });
const cors = origin => ORIGINS.includes(origin)
  ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type, X-Alert-Code, X-Cards', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', Vary: 'Origin' } : {};
function sameCode(a, b) { // constant time
  if (typeof a !== 'string' || typeof b !== 'string' || !b) return false;
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
const cad = v => 'CA$' + (v < 100 ? v.toFixed(2) : Math.round(v));
const legacyId = it => it.legacyItemId ?? String(it.itemId).split('|')[1] ?? it.itemId;
const money = m => m && m.value != null ? Number(m.value) : null;

async function loadState(env) {
  const s = await env.STATE.get('state', 'json') ?? {};
  if (s.day !== today()) Object.assign(s, { day: today(), calls: 0, getItems: 0, capWarned: false, ntfyFail: 0, ntfyCodes: {}, salesCalls: 0, salesN: 0 });
  s.seen ??= {}; s.sent ??= {}; s.wm ??= {}; s.quiet ??= []; s.blocked ??= []; s.failed ??= []; s.ntfyCodes ??= {}; s.capd ??= {}; s.salesBuf ??= [];
  // Purge: seen listings after 3 days, notified ones after 30 days (keeps the record small and fast to read).
  const now = Date.now();
  for (const [id, t] of Object.entries(s.seen)) if (now - t > 3 * DAY_MS) delete s.seen[id];
  for (const [id, t] of Object.entries(s.sent)) if (now - t > 30 * DAY_MS) delete s.sent[id];
  for (const [id, t] of Object.entries(s.capd)) if (now - t > DAY_MS) delete s.capd[id];
  s.blocked = s.blocked.filter(b => now - b.t < 30 * DAY_MS);
  s.failed = (s.failed ?? []).filter(b => now - b.t < 30 * DAY_MS);
  return s;
}

async function token(env, s) {
  if (s.tok && s.tokExp > Date.now() + 60e3) return s.tok;
  const r = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + btoa(`${env.EBAY_CLIENT_ID}:${env.EBAY_CLIENT_SECRET}`), 'User-Agent': UA },
    body: 'grant_type=client_credentials&scope=' + encodeURIComponent('https://api.ebay.com/oauth/api_scope'),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error(`jeton refusé (HTTP ${r.status})`);
  s.tok = d.access_token; s.tokExp = Date.now() + (d.expires_in ?? 7200) * 1000;
  return s.tok;
}

async function ebay(tok, path) {
  const r = await fetch(API + path, { headers: { Authorization: `Bearer ${tok}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_CA',
    'X-EBAY-C-ENDUSERCTX': 'contextualLocation=' + encodeURIComponent('country=CA'), 'User-Agent': UA } });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, d };
}

// Card index (data/alert-cards.json, rebuilt every 3 hours by the collection Action), kept in memory.
let cardsCache = null;
async function cardIndex() {
  if (cardsCache && Date.now() - cardsCache.at < 3600e3) return cardsCache.list;
  const r = await fetch(SITE + 'data/alert-cards.json', { cf: { cacheTtl: 3600 } });
  if (!r.ok) throw new Error(`index des cartes indisponible (HTTP ${r.status})`);
  // Each Pokémon's index is built only when a new title names it (CPU limit of the free plan: 10 ms per run).
  const list = (await r.json()).map(p => ({ d: p.d, n: p.n, cards: p.cards, get index() { return this._i ??= indexCards(this.cards); } }));
  cardsCache = { at: Date.now(), list };
  return list;
}
const groupsOf = list => { const g = []; for (let i = 0; i < list.length; i += 9) g.push(list.slice(i, i + 9)); return g; };

// One eBay item summary -> what it is for me, or null. missing = synced data from the app.
let auctionSales = null; // set by runAlerts (loadSales)
function evaluate(it, pokemon, missing) {
  const title = it.title ?? '';
  if (excluded(title) || gradeOf(title)) return null;
  let m = null, p = null;
  const low = title.toLowerCase();
  for (const x of pokemon) {
    if (!low.includes(x.n.toLowerCase())) continue; // cheap test first: the index is built only when needed
    m = matchCard(title, x.n, x.index); if (m) { p = x; break; }
  }
  if (!m) return null;
  const card = missing.cards[m.id];
  if (!card) return null; // no missing version for this card
  const versions = card.v.map(([key, label, custom, miss, usd, k, typed]) => ({ key, label, custom: !!custom, miss: !!miss, usd, k: k ?? null, typed }));
  const v = alertVersion(versionOf(versionHints(title), versions), versions); // written version, or cheapest plausible (à confirmer)
  if (!v) return null;
  v.sales = versionSales(v.typed, auctionSales?.get(m.id), v.key, versions); // eBay reference (3 sales or more)
  const rate = missing.settings.rate ?? 1.4;
  const toCad = (x, cur) => x == null ? null : cur === 'USD' ? x * rate : x;
  const opts = it.buyingOptions ?? [], auction = opts.includes('AUCTION') && !opts.includes('FIXED_PRICE');
  const pr = auction ? (it.currentBidPrice ?? it.price) : it.price;
  const price = toCad(money(pr), pr?.currency);
  if (price == null) return null;
  const shipCost = it.shippingOptions?.[0]?.shippingCost;
  const total = price + (toCad(money(shipCost), shipCost?.currency) ?? 0);
  const cond = conditionFromTitle(title);
  return { id: legacyId(it), it, card: m.id, cardName: card.name, v, total, tcg: v.usd == null ? null : v.usd * rate,
    k: cond?.k ?? null, ks: cond?.src ?? null, q: m.q, offer: (it.buyingOptions ?? []).includes('BEST_OFFER'),
    shipKnown: !!shipCost, img: it.image?.imageUrl ?? null, title, auction, bids: it.bidCount ?? null, end: it.itemEndDate ?? null };
}
// Reliability of each TCGplayer price (data/ref-stats.json, built every night by tools/market.mjs):
// { "productId|finish": [30-day median, lowest TCGplayer listing today, fragile 0/1] } in US cents.
let refStats = null, refAt = 0;
async function loadRefStats() {
  if (refStats && Date.now() - refAt < 3600e3) return refStats;
  try {
    const r = await fetch(SITE + 'data/ref-stats.json', { cf: { cacheTtl: 3600 } });
    if (r.ok) { refStats = (await r.json()).s ?? {}; refAt = Date.now(); }
    // References fixed by hand (data/ref-overrides.json, US $ NM), also merged by tools/market.mjs every night.
    const o = await fetch(SITE + 'data/ref-overrides.json', { cf: { cacheTtl: 3600 } }).then(x => x.ok ? x.json() : {}).catch(() => ({}));
    if (refStats) for (const [k, v] of Object.entries(o.s ?? {})) if (v?.nm > 0) refStats[k] = [Math.round(v.nm * 100), null, 0];
  } catch {}
  return refStats ?? {};
}
// Alerts the former rule would have sent and the new one did not (Réglages > journal, 30 days).
// Alerts ntfy refused 3 times: kept in the journal (and resent with the next run's summary).
// Shop alert (built by tools/shops.mjs): { lv, tooGood, name, ver, k, shop, total, shipKnown, pick, diff, ref, src, url, img, drop }
const shopTitle = a => a.tooGood ? `⚠️ 🏪 Trop beau · ${a.diff} % sous la réf. : ${a.name}`
  : a.lv ? `⚠️ 🏪 Boutique · ${a.diff} % sous la réf. prudente : ${a.name}` : `🏪 Boutique · ${a.diff} % sous la réf. : ${a.name}`;
const shopLine = a => `🏪 ${a.name} · ${a.ver}\n${a.k ?? 'État non précisé (compté LP)'} · ${cad(a.total)}${a.pick ? ` · retrait ${a.pick}` : a.shipKnown ? ' livré' : ' + port ?'} · ${a.shop}${a.drop ? ' · prix en baisse' : ''}\n`
  + `${a.diff} % sous ${cad(a.ref)} (${a.lv && !a.tooGood ? 'réf. prudente : ' : ''}${a.src})`
  + (a.tooGood ? '\n⚠️ trop beau : vérifier la version et les photos' : a.lv ? '\n⚠️ marché mince : vérifie les ventes eBay' : '');
// Shop list synced by the app (settings.shops), checked field by field.
function shopsOf(list) {
  if (!Array.isArray(list)) return undefined;
  const str = (v, n, re) => typeof v === 'string' && v.length <= n && (!re || re.test(v)) ? v : undefined;
  const num = (v, hi) => typeof v === 'number' && v >= 0 && v <= hi ? v : undefined; // absent = the default
  return list.slice(0, 60).map(x => ({ id: str(x?.id, 40, /^[\w-]+$/), name: str(x?.name, 60), url: str(x?.url, 200, /^https:\/\/[\w.-]+$/),
    coll: Array.isArray(x?.coll) ? x.coll.filter(c => str(c, 100, /^[\w-]+$/)).slice(0, 5) : undefined,
    on: typeof x?.on === 'boolean' ? x.on : undefined, ship: num(x?.ship, 100), free: num(x?.free, 10000), pick: str(x?.pick, 30), pickOn: !!x?.pickOn, added: !!x?.added }))
    .filter(x => x.id).map(x => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)));
}
// Favourite eBay sellers (IDs, lower case), kept in this private storage only, never logged.
function favsOf(list) {
  return Array.isArray(list) ? [...new Set(list.filter(x => typeof x === 'string').map(x => x.trim().toLowerCase()).filter(x => /^[\w.\-*]{1,64}$/.test(x)))].slice(0, 50) : [];
}

function logFailed(s, e, url) {
  s.failed.push({ t: Date.now(), id: e.id, c: e.cardName, v: e.v.label, p: Math.round(e.total * 100) / 100, u: url,
    why: `ntfy refusé (${Object.keys(ntfyCodes).join(', ') || 'HTTP ' + lastNtfy})` });
  s.failed = s.failed.slice(-100);
}
function logBlocked(s, e, L) {
  if (!L || L.lvl || !L.oldOk) return;
  s.blocked.push({ t: Date.now(), id: e.id, c: e.cardName, v: e.v.label, k: e.k, p: Math.round(e.total * 100) / 100,
    o: Math.round(L.old.ref * 100) / 100, why: L.why, a: e.auction ? 1 : 0 });
  s.blocked = s.blocked.slice(-300);
}
const soldUrl = e => 'https://www.ebay.ca/sch/i.html?' + new URLSearchParams({ _nkw: `${e.cardName.replace(/\s*\([^)]*\)\s*$/, '')} ${e.v.custom ? e.v.label.replace(/[()·:]/g, ' ') : ''}`.replace(/\s+/g, ' ').trim(),
  _sacat: '183454', LH_Sold: '1', LH_Complete: '1' });

// ---------- ntfy ----------
// ntfy.sh sometimes refuses a message (shared Cloudflare addresses, rate limits): up to 3 tries, then false
// (the alert then waits in the state and goes out with the next run's summary). Logs: HTTP status only.
let lastNtfy = 0, ntfyFails = 0, ntfyCodes = {};
async function notify(env, { title, message, click, tags = [], priority = 4, attach, more = [] }) {
  if (!env.NTFY_TOPIC) return false;
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise(r => setTimeout(r, i === 1 ? 3000 : 8000)); // spaced tries: 0 s, 3 s, 11 s
    try {
      // NTFY_TOKEN (Cloudflare secret, optional): messages counted on my ntfy.sh account, not on Cloudflare's shared addresses.
      const r = await fetch('https://ntfy.sh/', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(env.NTFY_TOKEN ? { Authorization: `Bearer ${env.NTFY_TOKEN}` } : {}) },
        body: JSON.stringify({ topic: env.NTFY_TOPIC, title, message, click, tags, priority,
          ...(attach ? { attach, filename: 'carte.jpg' } : {}),
          ...(click ? { actions: [{ action: 'view', label: 'Voir sur eBay', url: click, clear: true }, ...more] } : {}) }) });
      lastNtfy = r.status;
      if (r.ok) return true;
      const code = (await r.json().catch(() => ({}))).code; // ntfy error code, e.g. 42901 = rate limit
      const k = code ? `${r.status}/${code}` : String(r.status);
      ntfyCodes[k] = (ntfyCodes[k] ?? 0) + 1;
    } catch { lastNtfy = 0; ntfyCodes.reseau = (ntfyCodes.reseau ?? 0) + 1; }
  }
  console.log(`ntfy refusé (HTTP ${lastNtfy}) après 3 essais.`);
  ntfyFails++;
  return false;
}
const photo = e => e.img ? e.img.replace(/s-l\d+\./, 's-l500.') : undefined;
const left = iso => { const m = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60000)); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
const refText = L => L.noRef ? 'pas de prix de référence' : `${Math.round(-L.a.diff)} % sous ${cad(L.a.ref)} (${L.lvl === 'check' && !L.tooGood ? 'réf. prudente : ' : ''}${L.src})`;
const warn = L => L.lvl !== 'check' ? '' : '\n⚠️ ' + (L.noRef ? 'pas de prix de référence : vérifie les ventes eBay' : L.tooGood ? 'trop beau : vérifier la version et les photos' : 'marché mince : vérifie les ventes eBay');
const auctionLine = (e, L) => `${e.cardName} · ${e.v.label}\n${e.k ? `${e.k} (titre)` : 'État non précisé (compté LP)'} · mise ${cad(e.total)}${e.shipKnown ? ' livré' : ' + livraison ?'} · ${refText(L)}${e.bids != null ? ` · ${e.bids} enchère${e.bids > 1 ? 's' : ''}` : ''}${warn(L)}`;
const line = (e, L) => `${e.cardName} · ${e.v.label}\n${e.k ? `${e.k} (${e.ks === 'a' ? 'eBay' : 'titre'})` : 'État non précisé (compté LP)'} · ${cad(e.total)}${e.shipKnown ? ' livré' : ' + livraison ?'} · ${refText(L)}${e.offer ? ' · Offre possible' : ''}${warn(L)}`;
// One alert, by level: normal notification, or low priority (no sound) with an "eBay vendus" button.
const alertMsg = (e, L, auction) => L.lvl === 'check'
  ? { title: L.noRef ? `⚠️ Pas de prix de référence : ${e.cardName}` : L.tooGood ? `⚠️ Trop beau · ${Math.round(-L.a.diff)} % sous la réf. : ${e.cardName}` : `⚠️ Marché mince · ${Math.round(-L.a.diff)} % sous la réf. prudente : ${e.cardName}`, priority: 2, tags: ['warning'],
      more: [{ action: 'view', label: 'eBay vendus', url: soldUrl(e) }] }
  : auction ? { title: `⏱ Fin dans ${left(e.end)} : ${e.cardName}`, tags: ['hourglass'] }
  : { title: `🔔 ${Math.round(-L.a.diff)} % sous le prix : ${e.cardName}`, tags: ['moneybag'] };

// Toronto hour, quiet hours "23 -> 7" wrap around midnight.
function isQuiet(settings) {
  const from = settings.quietFrom ?? 23, to = settings.quietTo ?? 7;
  if (from === to) return false;
  const h = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  return from < to ? h >= from && h < to : h >= from || h < to;
}

// ---------- auction sales ----------
// The collection Action writes to KV "watch" the Canadian auctions (sure card, raw) ending in the next 8 hours:
// [{ i: item number, e: end, c: card, h: version hints, k: condition from the title }]. Each run, those ending in the
// next 5 minutes are read in one getItems call (up to 20): last bid + shipping = sale price (a bid placed in the very
// last seconds is missed: the price is then a little low, which keeps the reference prudent). Kept only with 1 bid
// or more. Buffered in the state, added once an hour to KV "sales30" (last 30 days, one sale per item: used by the
// alerts, and merged by the Action into data/sales.bin, encrypted). No title, no seller.
let watchCache = null, salesCache = null;
// Auction sales of the last 30 days by card (KV "sales30"), kept in memory for an hour.
async function loadSales(env) {
  if (salesCache && Date.now() - salesCache.at < 3600e3) return salesCache.m;
  const m = new Map();
  for (const x of (await env.STATE.get('sales30', 'json')) ?? []) (m.get(x.c) ?? m.set(x.c, []).get(x.c)).push(x);
  salesCache = { at: Date.now(), m };
  return m;
}
async function captureSales(env, s, rate, stats) {
  if ((s.salesCalls ?? 0) < SALES_DAY) {
    if (!watchCache || Date.now() - watchCache.at > 15 * 60e3) watchCache = { at: Date.now(), list: (await env.STATE.get('watch', 'json')) ?? [] };
    const now = Date.now();
    // At most 8 a run (free plan: 50 outgoing requests per run, the alert searches need the rest).
    const due = watchCache.list.filter(w => { const end = Date.parse(w.e); return end > now && end <= now + 330e3 && !s.capd[w.i]; })
      .slice(0, Math.min(8, SALES_DAY - (s.salesCalls ?? 0)));
    if (due.length) {
      const tok = await token(env, s);
      const items = [], codes = {};
      for (const w of due) {
        const r = await ebay(tok, `/item/${encodeURIComponent(`v1|${w.i}|0`)}`);
        s.salesCalls = (s.salesCalls ?? 0) + 1; stats.calls++; s.capd[w.i] = now;
        if (r.ok) items.push(r.d); else codes[r.status] = (codes[r.status] ?? 0) + 1;
      }
      if (Object.keys(codes).length) console.log(`Ventes : getItem refusé (${Object.entries(codes).map(([k, n]) => 'HTTP ' + k + ' x' + n).join(', ')}).`);
      const toCad = m => m && m.value != null ? Number(m.value) * (m.currency === 'USD' ? rate : 1) : null;
      for (const it of items) {
        const id = String(legacyId(it)), w = due.find(x => String(x.i) === id);
        const bids = it.bidCount ?? 0, bid = toCad(it.currentBidPrice ?? it.price);
        if (!w || !bids || bid == null || it.reservePriceMet === false) continue; // reserve not met: no sale
        const ship = it.shippingOptions?.[0]?.shippingCost, c = conditionFromApi(it.conditionDescriptors);
        s.salesBuf.push({ i: id, c: w.c, h: w.h ?? [], k: c?.k ?? w.k ?? null, p: Math.round((bid + (toCad(ship) ?? 0)) * 100) / 100,
          d: w.e.slice(0, 10), b: bids, ...(ship ? {} : { ns: 1 }) });
        s.salesN = (s.salesN ?? 0) + 1; stats.sales = (stats.sales ?? 0) + 1;
      }
    }
  }
  if (s.salesBuf.length && (new Date().getUTCMinutes() < 5 || s.salesBuf.length >= 40)) {
    const since = new Date(Date.now() - 30 * DAY_MS).toISOString().slice(0, 10);
    const all = new Map(((await env.STATE.get('sales30', 'json')) ?? []).map(x => [x.i, x]));
    for (const x of s.salesBuf) all.set(x.i, x);
    await env.STATE.put('sales30', JSON.stringify([...all.values()].filter(x => x.d >= since)));
    s.salesBuf = []; salesCache = null;
  }
}

// ---------- alerts (cron) ----------
async function runAlerts(env, when = Date.now()) {
  const s = await loadState(env);
  const stats = { calls: 0, new: 0, matched: 0, sent: 0, queued: 0, auctions: 0 };
  ntfyFails = 0; ntfyCodes = {};
  let err = null;
  try {
    if (!env.EBAY_CLIENT_ID || !env.EBAY_CLIENT_SECRET) { console.log('Clés eBay absentes.'); return; }
    const missing = await env.STATE.get('missing', 'json');
    if (!missing) { console.log('Pas encore synchronisé depuis l’app.'); return; }
    await captureSales(env, s, missing.settings?.rate ?? 1.4, stats).catch(e => console.log(`Ventes : erreur ${String(e.message ?? e).slice(0, 80)}`));
    const sellerCalls = (await env.STATE.get('seller', 'json'))?.[today()] ?? 0;
    if (s.calls >= CAP_ALERTS || s.calls + sellerCalls >= CAP_TOTAL) {
      if (!s.capWarned) { s.capWarned = await notify(env, { title: 'PokeCollect : alertes en pause', message: 'Plafond d’appels eBay du jour atteint. Reprise demain.', tags: ['pause_button'], priority: 2 }); }
      console.log(`Plafond atteint (${s.calls} + ${sellerCalls} appels).`);
      return;
    }
    const settings = missing.settings ?? {}, coefs = settings.coefs ?? { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25, DMG: 0.15 };
    const pct = settings.pct ?? 25, min = settings.min ?? 20, quiet = isQuiet(settings);
    const pokemon = await cardIndex();
    const st = await loadRefStats();
    auctionSales = await loadSales(env).catch(() => null);
    const tok = await token(env, s);
    const hits = [], favHits = [], favs = new Set(settings.favSellers ?? []);
    for (const [gi, group] of groupsOf(pokemon).entries()) {
      const q = new URLSearchParams({ q: `(${group.map(p => p.n).join(',')})`, category_ids: '183454', limit: '200', sort: 'newlyListed',
        filter: 'buyingOptions:{FIXED_PRICE},itemLocationCountry:CA,deliveryCountry:CA' });
      const r = await ebay(tok, `/item_summary/search?${q}`); s.calls++; stats.calls++;
      if (!r.ok) { console.log(`Recherche ${gi + 1} refusée (HTTP ${r.status}${r.d.errors?.[0]?.errorId ? ', erreur ' + r.d.errors[0].errorId : ''}).`); continue; }
      const items = r.d.itemSummaries ?? [];
      const first = !s.wm[gi];
      const mark = s.wm[gi] ?? '';
      const newest = items.reduce((m, it) => (it.itemCreationDate ?? '') > m ? it.itemCreationDate : m, mark);
      s.wm[gi] = newest || new Date().toISOString();
      if (first) continue; // first run: remember where we are, do not notify old listings
      for (const it of items) {
        if ((it.itemCreationDate ?? '') <= mark) continue;
        const id = legacyId(it);
        if (s.seen[id]) continue;
        stats.new++;
        const e = evaluate(it, group, missing);
        if (!e) continue;
        s.seen[id] = Date.now(); stats.matched++;
        if (s.sent[id]) continue;
        // Without condition in the title: is it worth asking eBay? (only if it would pass even as Near Mint)
        if (!e.k && s.getItems < GET_ITEM_DAY && s.calls < CAP_ALERTS) {
          const best = levels({ ...e, k: 'NM' }, st, settings, coefs, pct, min);
          if (best?.lvl || best?.oldOk) {
            const g = await ebay(tok, `/item/${encodeURIComponent(it.itemId)}`); s.calls++; s.getItems++; stats.calls++;
            const c = g.ok ? conditionFromApi(g.d.conditionDescriptors) : null;
            if (c) { e.k = c.k; e.ks = 'a'; }
          }
        }
        const L = levels(e, st, settings, coefs, pct, min);
        if (L?.lvl) hits.push({ e, L });
        else if (settings.favAlert && favs.has((it.seller?.username ?? '').toLowerCase()) && L?.a?.ref && e.total <= L.a.ref && !e.v.doubt) favHits.push({ e, L });
        else logBlocked(s, e, L);
      }
    }
    for (const { e, L } of hits) {
      s.sent[e.id] = Date.now();
      const url = `https://www.ebay.ca/itm/${e.id}`, lv = L.lvl === 'check' ? 1 : 0;
      if (quiet) { s.quiet.push({ m: line(e, L), u: url, lv }); stats.queued++; continue; }
      if (await notify(env, { ...alertMsg(e, L), message: line(e, L), click: url, attach: photo(e) })) stats.sent++;
      else { s.quiet.push({ m: line(e, L), u: url, r: 1, lv }); stats.queued++; logFailed(s, e, url); } // not lost: sent with the next summary
    }
    // ⭐ Favourite seller: one of my missing versions at or under the reference (not a deal): no sound, no seller name.
    for (const { e, L } of favHits) {
      s.sent[e.id] = Date.now(); stats.fav = (stats.fav ?? 0) + 1;
      const url = `https://www.ebay.ca/itm/${e.id}`, m = line(e, { ...L, lvl: 'ok' }).replace(/\d+ % sous /, `${Math.max(0, Math.round(-L.a.diff))} % sous `);
      if (quiet) { s.quiet.push({ m: '⭐ ' + m, u: url, lv: 1 }); stats.queued++; continue; }
      if (await notify(env, { title: `⭐ Vendeur favori : ${e.cardName}`, message: m, click: url, attach: photo(e), priority: 2, tags: ['star'] })) stats.sent++;
      else { s.quiet.push({ m: '⭐ ' + m, u: url, r: 1, lv: 1 }); stats.queued++; }
    }
    // Auctions ending soon (sniping a forgotten auction): every 15 minutes, not during quiet hours (they would be over).
    const minute = Math.floor(when / 60000) % 60;
    if (!quiet && settings.auctions !== false && minute % AUCTION_EVERY === 0 && s.calls + 3 <= CAP_ALERTS) {
      const win = (settings.auctionMin ?? 60) * 60000, now = Date.now();
      for (const group of groupsOf(pokemon)) {
        const q = new URLSearchParams({ q: `(${group.map(p => p.n).join(',')})`, category_ids: '183454', limit: '200', sort: 'endingSoonest',
          filter: 'buyingOptions:{AUCTION},itemLocationCountry:CA,deliveryCountry:CA' });
        const r = await ebay(tok, `/item_summary/search?${q}`); s.calls++; stats.calls++;
        if (!r.ok) { console.log(`Enchères refusées (HTTP ${r.status}).`); continue; }
        for (const it of r.d.itemSummaries ?? []) {
          const end = Date.parse(it.itemEndDate ?? '');
          if (!(end > now + 120000)) continue; // ends in less than 2 minutes: too late
          if (end - now > win) break;          // sorted by end: the rest ends later
          const id = 'a' + legacyId(it);
          if (s.sent[id]) continue;
          const e = evaluate(it, group, missing);
          if (!e || !e.auction) continue;
          const L = levels(e, st, settings, coefs, pct, min);
          if (!L?.lvl) { if (!s.blocked.some(b => b.id === e.id)) logBlocked(s, e, L); continue; }
          s.sent[id] = Date.now();
          const url = `https://www.ebay.ca/itm/${e.id}`;
          if (await notify(env, { ...alertMsg(e, L, true), message: auctionLine(e, L), click: url, attach: photo(e) })) stats.auctions++;
          else { s.quiet.push({ m: auctionLine(e, L), u: url, r: 1, lv: L.lvl === 'check' ? 1 : 0 }); logFailed(s, e, url); }
        }
      }
    }
    // Shops (tools/shops.mjs, once a day): alerts left in KV "shop-alerts", sent once.
    const shopAlerts = await env.STATE.get('shop-alerts', 'json');
    if (shopAlerts?.length) {
      await env.STATE.delete('shop-alerts');
      for (const a of shopAlerts.slice(0, 20)) {
        const m = shopLine(a), lv = a.lv ? 1 : 0;
        if (quiet) { s.quiet.push({ m, u: a.url, lv }); stats.queued++; continue; }
        const ok = await notify(env, { title: shopTitle(a), message: m, click: a.url, attach: a.img ?? undefined, priority: lv ? 2 : 4, tags: lv ? ['warning'] : ['convenience_store'] });
        if (ok) stats.sent++; else { s.quiet.push({ m, u: a.url, r: 1, lv }); stats.queued++; logFailed(s, { id: 'shop', cardName: a.name, v: { label: a.ver }, total: a.total }, a.url); }
      }
    }
    // Listings found late by the collection Action (tools/late-alerts.mjs, same rules): sent once, never twice.
    const late = await env.STATE.get('late-alerts', 'json');
    if (Array.isArray(late) && late.length) {
      await env.STATE.delete('late-alerts');
      for (const a of late.slice(0, 20)) {
        const id = String(a?.id ?? ''), e = a?.e, L = a?.L;
        if (!/^\d{6,20}$/.test(id) || s.sent[id] || !e?.cardName || !e.v?.label || !(e.total > 0) || !['ok', 'check'].includes(L?.lvl)) continue;
        e.id = id; L.a ??= { diff: null, ref: null };
        s.sent[id] = Date.now();
        const url = `https://www.ebay.ca/itm/${id}`, lv = L.lvl === 'check' ? 1 : 0, m = line(e, L) + '\n(annonce trouvée en retard)';
        if (quiet) { s.quiet.push({ m, u: url, lv }); stats.queued++; continue; }
        if (await notify(env, { ...alertMsg(e, L), message: m, click: url, attach: photo(e) })) stats.sent++;
        else { s.quiet.push({ m, u: url, r: 1, lv }); stats.queued++; logFailed(s, e, url); }
      }
    }
    s.quiet = s.quiet.slice(-50);
    if (!quiet && s.quiet.length) { // end of quiet hours: one digest
      const n = s.quiet.length;
      const night = s.quiet.some(x => !x.r);
      const ok = await notify(env, { title: `PokeCollect : ${n} alerte${n > 1 ? 's' : ''} ${night ? 'pendant les heures silencieuses' : 'en attente'}`, priority: 3, tags: ['crescent_moon'],
        message: s.quiet.slice(0, 8).map(x => `${x.lv ? '⚠️ ' : ''}${x.m}\n${x.u}`).join('\n\n') + (n > 8 ? `\n\n… et ${n - 8} autre(s)` : ''), click: s.quiet[0].u });
      if (ok) { const sentNow = new Set(s.quiet.map(x => x.u)); for (const f of s.failed) if (sentNow.has(f.u)) f.late = 1; s.quiet = []; }
    }
  } catch (e) {
    err = String(e.message ?? e).slice(0, 120);
    console.log(`Erreur : ${err}`);
  } finally {
    s.ntfyFail = (s.ntfyFail ?? 0) + ntfyFails;
    for (const [k, n] of Object.entries(ntfyCodes)) s.ntfyCodes[k] = (s.ntfyCodes[k] ?? 0) + n;
    if (ntfyFails) console.log(`ntfy : codes ${Object.entries(ntfyCodes).map(([k, n]) => k + ' x' + n).join(', ')}`);
    s.last = { at: new Date().toISOString(), calls: stats.calls, matched: stats.matched, sent: stats.sent + stats.auctions, err };
    await env.STATE.put('state', JSON.stringify(s)); // the run's only write
    console.log(`Passage : ${stats.calls} appels (${s.calls} aujourd’hui), ${stats.new} nouvelles annonces, ${stats.matched} à moi, ${stats.sent} notifiées (${stats.fav ?? 0} ⭐ favoris), ${stats.auctions} enchères, ${stats.queued} en attente, ${stats.sales ?? 0} ventes d’enchères lues.`);
  }
}

// One sample notification per alert level, once, when the KV key "test-levels" exists (set by hand with wrangler).
async function levelTests(env) {
  if (!(await env.STATE.get('test-levels'))) return;
  await env.STATE.delete('test-levels');
  ntfyFails = 0; ntfyCodes = {};
  const e = { cardName: "Torchic 3 (McDonald's Collection 2015)", v: { label: 'Holo', custom: false }, k: 'LP', ks: 't', total: 30, shipKnown: true, offer: false };
  const ok = { lvl: 'ok', a: { diff: -40, ref: 50 }, src: 'TCGplayer médiane 30 j' };
  const chk = { lvl: 'check', a: { diff: -30, ref: 42.86 }, src: 'annonce TCGplayer la moins chère' };
  const url = SITE;
  await notify(env, { ...alertMsg(e, ok), title: '[TEST] ' + alertMsg(e, ok).title, message: line(e, ok), click: url });
  await notify(env, { ...alertMsg(e, chk), title: '[TEST] ' + alertMsg(e, chk).title, message: line(e, chk), click: url });
  const a = { lv: 0, name: e.cardName, ver: 'Holo', k: 'NM', shop: 'Boutique test', total: 30, shipKnown: true, diff: 40, ref: 50, src: 'TCGplayer médiane 30 j' };
  await notify(env, { title: '[TEST] ' + shopTitle(a), message: shopLine(a), click: url, priority: 4, tags: ['convenience_store'] });
  const res = `Notifications de test des trois niveaux : ${ntfyFails ? ntfyFails + ' refusée(s), codes ' + Object.entries(ntfyCodes).map(([k, n]) => k + ' x' + n).join(', ') : '3 acceptées par ntfy'}.`;
  await env.STATE.put('test-result', JSON.stringify({ at: new Date().toISOString(), res }), { expirationTtl: 7 * 86400 }); // rare: only after a test
  console.log(res);
}

// ---------- collection trigger ----------
// GitHub skips many scheduled runs: once an hour the Worker asks it to run the listings collection "only if the
// last update is over 2 h 30 old" (otherwise the run stops at once, no eBay call). Token: GH_DISPATCH_TOKEN,
// fine-grained, this repository only, Actions read/write. Without it, nothing happens.
async function startCollection(env) {
  if (!env.GH_DISPATCH_TOKEN) return;
  const r = await fetch('https://api.github.com/repos/ak3coki/PokeCollect/actions/workflows/ebay-listings.yml/dispatches', {
    method: 'POST', headers: { Authorization: 'Bearer ' + env.GH_DISPATCH_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': UA },
    body: JSON.stringify({ ref: 'main', inputs: { ifstale: 'true' } }) }).catch(() => null);
  console.log(`Collecte demandée à GitHub (HTTP ${r?.status ?? 0}).`);
}

// ---------- "chez ce vendeur" (live, nothing stored but the call count) ----------
// Seller ID from one of its listings (store names and display names are not IDs): one getItem call, counted with
// the seller searches. Nothing logged but numbers.
// Share link of the eBay app ("https://ebay.io/m/dRWIa1") -> listing number: only the redirect's address is read
// (one request to eBay's link shortener, no page content), never logged.
async function itemOfShortLink(link) {
  let url = link.trim();
  if (!/^https:\/\/(?:ebay\.io|ebay\.us|ebay\.to)\/m\/[A-Za-z0-9_-]{3,24}$/.test(url)) return null;
  for (let hop = 0; hop < 3; hop++) {
    const r = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': UA } }).catch(() => null);
    await r?.body?.cancel().catch(() => {}); // the page itself is never read
    const loc = r?.headers.get('Location');
    if (!loc) return null;
    const n = loc.match(/^https:\/\/[a-z.]*ebay\.[a-z.]+\/itm\/(?:[^/?#]*\/)?(\d{9,15})/i)?.[1];
    if (n) return n;
    if (!/^https:\/\/(?:[a-z]+\.)*ebay\.(?:io|us|to|ca|com)\//i.test(loc)) return null;
    url = loc;
  }
  return null;
}

async function sellerOfItem(env, item) {
  if (!/^\d{9,15}$/.test(item)) return { status: 400, body: { error: 'Numéro d’annonce invalide.' } };
  const counter = await env.STATE.get('seller', 'json') ?? {};
  const used = counter[today()] ?? 0, s = await loadState(env);
  if (s.calls + used + 1 > CAP_TOTAL) return { status: 429, body: { error: 'Plafond d’appels du jour atteint, réessaie demain.' } };
  const tok = await token(env, { ...s });
  const r = await ebay(tok, `/item/${encodeURIComponent(`v1|${item}|0`)}`);
  await env.STATE.put('seller', JSON.stringify({ ...counter, [today()]: used + 1 }));
  console.log(`Identifiant vendeur depuis une annonce : HTTP ${r.status}.`);
  const id = (r.d?.seller?.username ?? '').toLowerCase();
  if (!r.ok || !id) return { status: 404, body: { error: 'Annonce introuvable chez eBay (terminée ou mauvais numéro).' } };
  return { status: 200, body: { seller: id } };
}

async function sellerSearch(env, seller) {
  seller = String(seller ?? '').trim().replace(/^@/, '').toLowerCase(); // eBay user IDs are lower case
  if (!/^[\w.\-*]{1,64}$/.test(seller)) return { status: 400, body: { error: 'Nom de vendeur invalide.' } };
  const missing = await env.STATE.get('missing', 'json');
  if (!missing) return { status: 409, body: { error: 'Synchronise d’abord les alertes depuis l’app.' } };
  const counter = await env.STATE.get('seller', 'json') ?? {};
  const used = counter[today()] ?? 0, searches = counter.n?.[today()] ?? 0;
  const s = await loadState(env);
  if (searches >= SELLER_SEARCHES_DAY || s.calls + used + SELLER_PAGES > CAP_TOTAL) return { status: 429, body: { error: 'Plafond de recherches du jour atteint, réessaie demain.' } };
  const pokemon = await cardIndex();
  const tok = await token(env, { ...s }); // token not saved here (no extra write)
  const out = [], seen = new Set();
  let calls = 0, total = 0;
  // Same compact format as data/listings.bin (tools/ebay.mjs): the app's Annonces tab picks the version and compares.
  const toListing = (it, group) => {
    const title = it.title ?? '';
    if (excluded(title)) return null;
    const low = title.toLowerCase();
    let m = null, p = null;
    for (const x of group) { if (low.includes(x.n.toLowerCase()) && (m = matchCard(title, x.n, x.index))) { p = x; break; } }
    if (!m || !missing.cards[m.id]) return null; // not one of my cards with a missing version
    const opts = it.buyingOptions ?? [], auction = opts.includes('AUCTION') && !opts.includes('FIXED_PRICE');
    const price = auction ? (it.currentBidPrice ?? it.price) : it.price;
    if (money(price) == null) return null;
    const ship = it.shippingOptions?.[0]?.shippingCost, cond = conditionFromTitle(title);
    return { id: legacyId(it), d: p.d, c: m.id, q: m.q, t: title.slice(0, 120), i: it.image?.imageUrl ?? it.thumbnailImages?.[0]?.imageUrl ?? null,
      p: money(price), s: ship ? money(ship) : null, cur: price.currency, a: auction ? 1 : 0, e: it.itemEndDate ?? null,
      g: gradeOf(title), h: versionHints(title), k: cond?.k ?? null, ks: cond?.src ?? null,
      ...(opts.includes('BEST_OFFER') ? { o: 1 } : {}), ...(auction ? { b: it.bidCount ?? null } : {}) };
  };
  // Every group is searched once first; then the next pages, group after group, while calls remain.
  const queue = groupsOf(pokemon).map(group => ({ group, url: `/item_summary/search?${new URLSearchParams({ q: `(${group.map(p => p.n).join(',')})`, category_ids: '183454', limit: '200',
    filter: `sellers:{${seller}},buyingOptions:{FIXED_PRICE|AUCTION}` })}` }));
  const errors = [];
  let missed = 0, foreign = 0;
  for (let round = 0; queue.some(x => x.url); round++) {
    for (const x of queue) {
      if (!x.url) continue;
      if (calls >= SELLER_PAGES) { missed++; x.url = null; continue; }
      const r = await ebay(tok, x.url); calls++;
      if (!r.ok) { errors.push(`HTTP ${r.status}${r.d.errors?.[0]?.message ? ' : ' + r.d.errors[0].message.slice(0, 120) : ''}`); x.url = null; continue; }
      // An ID eBay does not know is ignored by the filter (everybody's listings come back): keep only this seller's.
      const page = r.d.itemSummaries ?? [];
      const mine = page.filter(it => (it.seller?.username ?? '').toLowerCase() === seller);
      if (page.length && !mine.length) { foreign += page.length; x.url = null; continue; }
      total += mine.length;
      for (const it of mine) {
        const l = toListing(it, x.group);
        if (!l || seen.has(l.id)) continue;
        seen.add(l.id); out.push(l);
      }
      x.url = r.d.next ? r.d.next.replace(API, '') : null;
    }
  }
  await env.STATE.put('seller', JSON.stringify({ [today()]: used + calls, n: { [today()]: searches + 1 } }));
  console.log(`Vendeur : ${calls} appels, ${total} annonces lues, ${out.length} à moi, ${errors.length} erreurs.`);
  if (!total && foreign) return { status: 404, body: { notFound: true, error: `eBay ne connaît pas l’identifiant « ${seller} ». Le nom de la boutique ou le nom affiché n’est souvent pas l’identifiant : colle plutôt le lien d’une de ses annonces (ebay.ca/itm/…).` } };
  if (errors.length && !total) return { status: 502, body: { error: `eBay a refusé la recherche (${errors[0]}).` } };
  const warn = [errors.length ? `${errors.length} recherche${errors.length > 1 ? 's' : ''} refusée${errors.length > 1 ? 's' : ''} par eBay (${errors[0]}) : résultats incomplets.` : '',
    missed ? 'Ce vendeur a beaucoup d’annonces : toutes n’ont pas pu être lues (plafond par recherche).' : ''].filter(Boolean).join(' ');
  return { status: 200, body: { items: out, read: total, calls, ...(warn ? { warn } : {}) } };
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(levelTests(env).then(() => runAlerts(env, event.scheduledTime)));
    if (Math.floor(event.scheduledTime / 60000) % 60 === 45) ctx.waitUntil(startCollection(env));
  },

  async fetch(req, env) {
    const origin = req.headers.get('Origin') ?? '';
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors(origin) });
    if (env.LIMIT) {
      const { success } = await env.LIMIT.limit({ key: req.headers.get('CF-Connecting-IP') ?? 'inconnu' }).catch(() => ({ success: true }));
      if (!success) return json({ error: 'Trop de requêtes : réessaie dans une minute.' }, 429, origin);
    }
    if (!sameCode(req.headers.get('X-Alert-Code') ?? '', env.ALERT_CODE)) return json({ error: 'Code incorrect.' }, 401, origin);
    const path = new URL(req.url).pathname;
    try {
      if (path === '/blocked' && req.method === 'GET') { // alerts the former rule would have sent (30 days)
        const s = await env.STATE.get('state', 'json') ?? {};
        return json({ items: (s.blocked ?? []).filter(b => Date.now() - b.t < 30 * DAY_MS).reverse(),
          failed: (s.failed ?? []).filter(b => Date.now() - b.t < 30 * DAY_MS).reverse() }, 200, origin);
      }
      if (path === '/status' && req.method === 'GET') {
        const s = await env.STATE.get('state', 'json') ?? {}, m = await env.STATE.get('missing', 'json');
        const seller = (await env.STATE.get('seller', 'json'))?.[today()] ?? 0;
        return json({ day: s.day ?? null, calls: s.day === today() ? s.calls : 0, sellerCalls: seller, cap: CAP_TOTAL,
          syncedAt: m?.at ?? null, cards: m ? Object.keys(m.cards).length : 0, waiting: s.quiet?.length ?? 0,
          last: s.last ?? null, ntfyFail: s.day === today() ? s.ntfyFail ?? 0 : 0, ntfyCodes: s.day === today() ? s.ntfyCodes ?? {} : {},
          failed: (s.failed ?? []).filter(f => !f.late && Date.now() - f.t < DAY_MS).length,
          sales: { calls: s.day === today() ? s.salesCalls ?? 0 : 0, n: s.day === today() ? s.salesN ?? 0 : 0, cap: SALES_DAY } }, 200, origin);
      }
      if (path === '/sync' && req.method === 'POST') {
        // Checked before writing: size (KV values are read every 5 minutes), shape, and numbers only in the settings.
        const text = await req.text();
        if (text.length > 2e6) return json({ error: 'Données trop grosses.' }, 413, origin);
        const body = JSON.parse(text);
        const okCard = c => c && typeof c.name === 'string' && c.name.length < 200 && Array.isArray(c.v) && c.v.length < 100
          && c.v.every(v => Array.isArray(v) && typeof v[0] === 'string' && typeof v[1] === 'string' && (v[4] == null || typeof v[4] === 'number') && (v[5] == null || (typeof v[5] === 'string' && v[5].length < 40))
          && (v[6] == null || (Array.isArray(v[6]) && v[6].length <= 60 && v[6].every(x => Array.isArray(x) && typeof x[0] === 'number' && x[0] > 0 && x[0] < 1e6 && (x[1] == null || ['NM', 'LP', 'MP', 'HP', 'DMG'].includes(x[1])) && typeof x[2] === 'string' && /^\d{4}-\d\d-\d\d$/.test(x[2])))));
        if (!body || typeof body.cards !== 'object' || Array.isArray(body.cards) || Object.keys(body.cards).length > 5000
          || !Object.values(body.cards).every(okCard)) return json({ error: 'Données invalides.' }, 400, origin);
        const num = (v, lo, hi) => typeof v === 'number' && v >= lo && v <= hi ? v : undefined;
        const st = body.settings ?? {}, coefs = {};
        for (const k of ['NM', 'LP', 'MP', 'HP', 'DMG']) coefs[k] = num(st.coefs?.[k], 0, 2) ?? { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25, DMG: 0.15 }[k];
        const settings = { rate: num(st.rate, 0.5, 3), pct: num(st.pct, 1, 99), min: num(st.min, 0, 100000), quietFrom: num(st.quietFrom, 0, 23),
          quietTo: num(st.quietTo, 0, 23), dealPct: num(st.dealPct, 0, 99), coefs,
          auctions: typeof st.auctions === 'boolean' ? st.auctions : undefined, auctionMin: num(st.auctionMin, 15, 720),
          checkGap: num(st.checkGap, 0, 1000), checkMin: num(st.checkMin, 0, 10000), shopShip: num(st.shopShip, 0, 100), shops: shopsOf(st.shops),
          favSellers: favsOf(st.favSellers), favAlert: st.favAlert === true };
        await env.STATE.put('missing', JSON.stringify({ at: new Date().toISOString(), cards: body.cards, settings }));
        console.log(`Synchronisation : ${Object.keys(body.cards).length} cartes.`);
        return json({ ok: true, cards: Object.keys(body.cards).length }, 200, origin);
      }
      if (path === '/test' && req.method === 'POST') {
        const ok = await notify(env, { title: 'PokeCollect : test', message: 'Les alertes arrivent bien sur ce téléphone. ✅', tags: ['white_check_mark'], priority: 3 });
        return json(ok ? { ok } : { error: `ntfy a refusé l’envoi (HTTP ${lastNtfy}), réessaie dans une minute.` }, ok ? 200 : 502, origin);
      }
      if (path === '/backup' && req.method === 'POST') {
        const bytes = await req.arrayBuffer();
        if (!bytes.byteLength || bytes.byteLength > BACKUP_MAX) return json({ error: 'Sauvegarde vide ou trop grosse.' }, 413, origin);
        const prev = (await env.STATE.list({ prefix: 'bk:latest' })).keys[0]?.metadata;
        if (prev && Date.now() - Date.parse(prev.at) < 60e3) return json({ error: 'Sauvegarde trop rapprochée.' }, 429, origin);
        const meta = { at: new Date().toISOString(), size: bytes.byteLength, cards: Number(req.headers.get('X-Cards')) || 0 };
        await env.STATE.put('bk:latest', bytes, { metadata: meta });
        await env.STATE.put('bk:' + today(), bytes, { metadata: meta, expirationTtl: 8 * 86400 });
        console.log(`Sauvegarde : ${bytes.byteLength} octets.`);
        return json({ ok: true, at: meta.at }, 200, origin);
      }
      if (path === '/backups' && req.method === 'GET') {
        const keys = (await env.STATE.list({ prefix: 'bk:' })).keys;
        return json({ items: keys.map(k => ({ key: k.name, ...k.metadata })).sort((a, b) => (b.key === 'bk:latest') - (a.key === 'bk:latest') || b.key.localeCompare(a.key)) }, 200, origin);
      }
      if (path === '/backup' && req.method === 'GET') {
        const key = new URL(req.url).searchParams.get('key') ?? 'bk:latest';
        if (!/^bk:(latest|\d{4}-\d{2}-\d{2})$/.test(key)) return json({ error: 'Sauvegarde inconnue.' }, 400, origin);
        const v = await env.STATE.get(key, 'arrayBuffer');
        if (!v) return json({ error: 'Sauvegarde introuvable.' }, 404, origin);
        return new Response(v, { headers: { 'Content-Type': 'application/octet-stream', ...cors(origin) } });
      }
      if (path === '/seller-id' && req.method === 'POST') {
        const { item, link } = await req.json();
        let it = String(item ?? '').trim();
        if (link) { it = await itemOfShortLink(String(link)); if (!it) return json({ error: 'Lien court eBay illisible : ouvre l’annonce et copie plutôt son adresse (ebay.ca/itm/…).' }, 400, origin); }
        const r = await sellerOfItem(env, it);
        return json(r.body, r.status, origin);
      }
      if (path === '/seller' && req.method === 'POST') {
        const { seller } = await req.json();
        const r = await sellerSearch(env, String(seller ?? '').trim());
        return json(r.body, r.status, origin);
      }
      return json({ error: 'Inconnu.' }, 404, origin);
    } catch (err) {
      console.log(`Erreur requête : ${String(err.message ?? err).slice(0, 120)}`);
      return json({ error: 'Erreur du Worker.' }, 500, origin);
    }
  },
};
