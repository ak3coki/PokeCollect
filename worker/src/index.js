// PokeCollect Cloudflare Worker (free plan): eBay alerts every 5 minutes + live "chez ce vendeur" search.
// Same matching rules as the Annonces tab (js/listing-match.js). Secrets (Cloudflare only, never in the repository):
// EBAY_CLIENT_ID, EBAY_CLIENT_SECRET, ALERT_CODE (shared with the app), NTFY_TOPIC (private ntfy subject).
// KV "STATE": key "state" (one write per 5-minute run: seen/notified listings, calls of the day, eBay token, quiet
// hours digest), key "missing" (written by the app's "Synchroniser les alertes"), key "seller" (calls of the day for
// the seller search, one write per search). Logs: numbers only (no title, price or seller name).
import { setVersionAliases } from '../../js/bulba-parse.js';
import { indexCards, matchCard, excluded, gradeOf, versionHints, versionOf, conditionFromTitle, conditionFromApi, assess } from '../../js/listing-match.js';
import aliases from '../../data/version-aliases.json';

setVersionAliases(aliases);

const SITE = 'https://ak3coki.github.io/PokeCollect/';
const ORIGINS = ['https://ak3coki.github.io', 'http://localhost:8765'];
const API = 'https://api.ebay.com/buy/browse/v1';
const UA = 'PokeCollect-personal/1.0 (personal card collection tracker)';
const CAP_ALERTS = 1150;  // eBay calls a day for alerts (new listings ~864, auctions ending ~200, getItem <= 50)
const CAP_TOTAL = 1350;   // all Worker calls a day, seller search included (with the collection Action ~2000: under 3,500)
const AUCTION_EVERY = 15; // minutes between two "auctions ending soon" checks (3 calls each, not during quiet hours)
const BACKUP_MAX = 5e6;   // bytes, encrypted collection backup (the Worker cannot read it)
const GET_ITEM_DAY = 50;  // condition read at eBay before an alert, when the title says nothing
const SELLER_SEARCHES_DAY = 40, SELLER_PAGES = 5;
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
  if (s.day !== today()) Object.assign(s, { day: today(), calls: 0, getItems: 0, capWarned: false, ntfyFail: 0 });
  s.seen ??= {}; s.sent ??= {}; s.wm ??= {}; s.quiet ??= [];
  // Purge: seen listings after 3 days, notified ones after 30 days (keeps the record small and fast to read).
  const now = Date.now();
  for (const [id, t] of Object.entries(s.seen)) if (now - t > 3 * DAY_MS) delete s.seen[id];
  for (const [id, t] of Object.entries(s.sent)) if (now - t > 30 * DAY_MS) delete s.sent[id];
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
  const versions = card.v.map(([key, label, custom, miss, usd]) => ({ key, label, custom: !!custom, miss: !!miss, usd }));
  const { v } = versionOf(versionHints(title), versions);
  if (!v || !v.miss) return null; // "à confirmer", or a version I have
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
const judge = (e, settings, coefs, pct) => assess({ total: e.total, tcg: e.tcg, cond: e.k, coefs, dealPct: pct,
  auction: false, graded: false, versionKnown: true, maxCAD: null });

// ---------- ntfy ----------
// ntfy.sh sometimes refuses a message (shared Cloudflare addresses, rate limits): up to 3 tries, then false
// (the alert then waits in the state and goes out with the next run's summary). Logs: HTTP status only.
let lastNtfy = 0, ntfyFails = 0;
async function notify(env, { title, message, click, tags = [], priority = 4, attach }) {
  if (!env.NTFY_TOPIC) return false;
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise(r => setTimeout(r, 700 * i));
    try {
      const r = await fetch('https://ntfy.sh/', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: env.NTFY_TOPIC, title, message, click, tags, priority,
          ...(attach ? { attach, filename: 'carte.jpg' } : {}),
          ...(click ? { actions: [{ action: 'view', label: 'Voir sur eBay', url: click, clear: true }] } : {}) }) });
      lastNtfy = r.status;
      if (r.ok) return true;
    } catch { lastNtfy = 0; }
  }
  console.log(`ntfy refusé (HTTP ${lastNtfy}) après 3 essais.`);
  ntfyFails++;
  return false;
}
const photo = e => e.img ? e.img.replace(/s-l\d+\./, 's-l500.') : undefined;
const left = iso => { const m = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60000)); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
const auctionLine = (e, a) => `${e.cardName} · ${e.v.label}\n${e.k ? `${e.k} (titre)` : 'État non précisé (compté LP)'} · mise ${cad(e.total)}${e.shipKnown ? ' livré' : ' + livraison ?'} · ${Math.round(-a.diff)} % sous ${cad(a.ref)}${e.bids != null ? ` · ${e.bids} enchère${e.bids > 1 ? 's' : ''}` : ''}`;
const line = (e, a) => `${e.cardName} · ${e.v.label}\n${e.k ? `${e.k} (${e.ks === 'a' ? 'eBay' : 'titre'})` : 'État non précisé (compté LP)'} · ${cad(e.total)}${e.shipKnown ? ' livré' : ' + livraison ?'} · ${Math.round(-a.diff)} % sous ${cad(a.ref)}${e.offer ? ' · Offre possible' : ''}`;

// Toronto hour, quiet hours "23 -> 7" wrap around midnight.
function isQuiet(settings) {
  const from = settings.quietFrom ?? 23, to = settings.quietTo ?? 7;
  if (from === to) return false;
  const h = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  return from < to ? h >= from && h < to : h >= from || h < to;
}

// ---------- alerts (cron) ----------
async function runAlerts(env, when = Date.now()) {
  const s = await loadState(env);
  const stats = { calls: 0, new: 0, matched: 0, sent: 0, queued: 0, auctions: 0 };
  ntfyFails = 0;
  let err = null;
  try {
    if (!env.EBAY_CLIENT_ID || !env.EBAY_CLIENT_SECRET) { console.log('Clés eBay absentes.'); return; }
    const missing = await env.STATE.get('missing', 'json');
    if (!missing) { console.log('Pas encore synchronisé depuis l’app.'); return; }
    const sellerCalls = (await env.STATE.get('seller', 'json'))?.[today()] ?? 0;
    if (s.calls >= CAP_ALERTS || s.calls + sellerCalls >= CAP_TOTAL) {
      if (!s.capWarned) { s.capWarned = await notify(env, { title: 'PokeCollect : alertes en pause', message: 'Plafond d’appels eBay du jour atteint. Reprise demain.', tags: ['pause_button'], priority: 2 }); }
      console.log(`Plafond atteint (${s.calls} + ${sellerCalls} appels).`);
      return;
    }
    const settings = missing.settings ?? {}, coefs = settings.coefs ?? { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25, DMG: 0.15 };
    const pct = settings.pct ?? 25, min = settings.min ?? 20, quiet = isQuiet(settings);
    const pokemon = await cardIndex();
    const tok = await token(env, s);
    const hits = [];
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
          const best = judge({ ...e, k: 'NM' }, settings, coefs, pct);
          if (best.deal && best.ref >= min) {
            const g = await ebay(tok, `/item/${encodeURIComponent(it.itemId)}`); s.calls++; s.getItems++; stats.calls++;
            const c = g.ok ? conditionFromApi(g.d.conditionDescriptors) : null;
            if (c) { e.k = c.k; e.ks = 'a'; }
          }
        }
        const a = judge(e, settings, coefs, pct);
        if (a.deal && a.ref >= min) hits.push({ e, a });
      }
    }
    for (const { e, a } of hits) {
      s.sent[e.id] = Date.now();
      const url = `https://www.ebay.ca/itm/${e.id}`;
      if (quiet) { s.quiet.push({ m: line(e, a), u: url }); stats.queued++; continue; }
      if (await notify(env, { title: `🔔 ${Math.round(-a.diff)} % sous le prix : ${e.cardName}`, message: line(e, a), click: url, tags: ['moneybag'], attach: photo(e) })) stats.sent++;
      else { s.quiet.push({ m: line(e, a), u: url, r: 1 }); stats.queued++; } // not lost: sent with the next summary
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
          const a = judge(e, settings, coefs, pct);
          if (!a.deal || a.ref < min) continue;
          s.sent[id] = Date.now();
          const url = `https://www.ebay.ca/itm/${e.id}`;
          if (await notify(env, { title: `⏱ Fin dans ${left(e.end)} : ${e.cardName}`, message: auctionLine(e, a), click: url, tags: ['hourglass'], attach: photo(e) })) stats.auctions++;
        }
      }
    }
    s.quiet = s.quiet.slice(-50);
    if (!quiet && s.quiet.length) { // end of quiet hours: one digest
      const n = s.quiet.length;
      const night = s.quiet.some(x => !x.r);
      const ok = await notify(env, { title: `PokeCollect : ${n} alerte${n > 1 ? 's' : ''} ${night ? 'pendant les heures silencieuses' : 'en attente'}`, priority: 3, tags: ['crescent_moon'],
        message: s.quiet.slice(0, 8).map(x => `${x.m}\n${x.u}`).join('\n\n') + (n > 8 ? `\n\n… et ${n - 8} autre(s)` : ''), click: s.quiet[0].u });
      if (ok) s.quiet = [];
    }
  } catch (e) {
    err = String(e.message ?? e).slice(0, 120);
    console.log(`Erreur : ${err}`);
  } finally {
    s.ntfyFail = (s.ntfyFail ?? 0) + ntfyFails;
    s.last = { at: new Date().toISOString(), calls: stats.calls, matched: stats.matched, sent: stats.sent + stats.auctions, err };
    await env.STATE.put('state', JSON.stringify(s)); // the run's only write
    console.log(`Passage : ${stats.calls} appels (${s.calls} aujourd’hui), ${stats.new} nouvelles annonces, ${stats.matched} à moi, ${stats.sent} notifiées, ${stats.auctions} enchères, ${stats.queued} en attente.`);
  }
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
async function sellerSearch(env, seller) {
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
  for (const group of groupsOf(pokemon)) {
    let url = `/item_summary/search?${new URLSearchParams({ q: `(${group.map(p => p.n).join(',')})`, category_ids: '183454', limit: '200',
      filter: `sellers:{${seller}},buyingOptions:{FIXED_PRICE|AUCTION}` })}`;
    while (url && calls < SELLER_PAGES) {
      const r = await ebay(tok, url); calls++;
      if (!r.ok) break;
      total += (r.d.itemSummaries ?? []).length;
      for (const it of r.d.itemSummaries ?? []) {
        const l = toListing(it, group);
        if (!l || seen.has(l.id)) continue;
        seen.add(l.id); out.push(l);
      }
      url = r.d.next ? r.d.next.replace(API, '') : null;
    }
  }
  await env.STATE.put('seller', JSON.stringify({ [today()]: used + calls, n: { [today()]: searches + 1 } }));
  console.log(`Vendeur : ${calls} appels, ${total} annonces lues, ${out.length} à moi.`);
  return { status: 200, body: { items: out, read: total, calls } };
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runAlerts(env, event.scheduledTime));
    if (Math.floor(event.scheduledTime / 60000) % 60 === 45) ctx.waitUntil(startCollection(env));
  },

  async fetch(req, env) {
    const origin = req.headers.get('Origin') ?? '';
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors(origin) });
    if (!sameCode(req.headers.get('X-Alert-Code') ?? '', env.ALERT_CODE)) return json({ error: 'Code incorrect.' }, 401, origin);
    const path = new URL(req.url).pathname;
    try {
      if (path === '/status' && req.method === 'GET') {
        const s = await env.STATE.get('state', 'json') ?? {}, m = await env.STATE.get('missing', 'json');
        const seller = (await env.STATE.get('seller', 'json'))?.[today()] ?? 0;
        return json({ day: s.day ?? null, calls: s.day === today() ? s.calls : 0, sellerCalls: seller, cap: CAP_TOTAL,
          syncedAt: m?.at ?? null, cards: m ? Object.keys(m.cards).length : 0, waiting: s.quiet?.length ?? 0,
          last: s.last ?? null, ntfyFail: s.day === today() ? s.ntfyFail ?? 0 : 0 }, 200, origin);
      }
      if (path === '/sync' && req.method === 'POST') {
        // Checked before writing: size (KV values are read every 5 minutes), shape, and numbers only in the settings.
        const text = await req.text();
        if (text.length > 2e6) return json({ error: 'Données trop grosses.' }, 413, origin);
        const body = JSON.parse(text);
        const okCard = c => c && typeof c.name === 'string' && c.name.length < 200 && Array.isArray(c.v) && c.v.length < 100
          && c.v.every(v => Array.isArray(v) && typeof v[0] === 'string' && typeof v[1] === 'string' && (v[4] == null || typeof v[4] === 'number'));
        if (!body || typeof body.cards !== 'object' || Array.isArray(body.cards) || Object.keys(body.cards).length > 5000
          || !Object.values(body.cards).every(okCard)) return json({ error: 'Données invalides.' }, 400, origin);
        const num = (v, lo, hi) => typeof v === 'number' && v >= lo && v <= hi ? v : undefined;
        const st = body.settings ?? {}, coefs = {};
        for (const k of ['NM', 'LP', 'MP', 'HP', 'DMG']) coefs[k] = num(st.coefs?.[k], 0, 2) ?? { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25, DMG: 0.15 }[k];
        const settings = { rate: num(st.rate, 0.5, 3), pct: num(st.pct, 1, 99), min: num(st.min, 0, 100000), quietFrom: num(st.quietFrom, 0, 23),
          quietTo: num(st.quietTo, 0, 23), dealPct: num(st.dealPct, 0, 99), coefs,
          auctions: typeof st.auctions === 'boolean' ? st.auctions : undefined, auctionMin: num(st.auctionMin, 15, 720) };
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
