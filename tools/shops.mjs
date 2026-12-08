// Online shops (Shopify, public JSON catalogue) -> data/shops.bin (app, "Boutiques" tab) + data/shops-hist.bin
// (this script only: price history). Both encrypted with EBAY_DATA_KEY (repository public). GitHub Actions only,
// once a day, slowly: one page of 250 products every 2 s (or the robots.txt crawl-delay), robots.txt respected,
// stop a shop at the first "too many requests". Reading only: nothing is ever bought.
// Matching: js/listing-match.js, "sûr" only (name + number with set size). Cards of my tracked Pokémon
// (data/alert-cards.json) and every Pokémon card worth 5 $ or more (data/market/cards.json, built by tools/market.mjs).
// Condition and version from the variant ("Near Mint Holofoil") or the title.
// Alerts "🏪 Boutique" for my missing versions (cards synced by the app, KV "missing"): new listing or price drop,
// 30 % or more under the reference, same levels as eBay (js/alert-levels.js); written to tools/.cache/shop-alerts.json,
// sent to the Worker's storage by the workflow, the Worker sends them (quiet hours, journal).
// Logs: numbers only. Usage: node tools/shops.mjs <missing.json> [--only id,id] [--max-pages n]
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { seal, unseal } from '../js/seal.js';
import { setVersionAliases } from '../js/bulba-parse.js';
import { indexCards, matchCard, excluded, gradeOf, versionHints, versionOf, conditionFromTitle } from '../js/listing-match.js';
import { levels, versionSales, alertVersion } from '../js/alert-levels.js';
import { shopList, delivered } from '../js/shops-list.js';
setVersionAliases(JSON.parse(await readFile('data/version-aliases.json', 'utf8')));

const UA = 'PokeCollect-personal/1.0 (personal card collection tracker)';
const PASS = process.env.EBAY_DATA_KEY;
if (!PASS) { console.log('Secret EBAY_DATA_KEY absent : rien à faire.'); process.exit(0); }
const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const json = (f, d) => readFile(f, 'utf8').then(JSON.parse).catch(() => d);
const today = new Date().toISOString().slice(0, 10), DAY = 864e5;
const dayN = d => Math.floor(Date.parse(d) / DAY);
const MAX_PAGES = Number(arg('--max-pages') ?? 400), PAUSE = 2000;

const missing = await json(process.argv[2], {});
const settings = missing.settings ?? {}, coefs = settings.coefs ?? { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25, DMG: 0.15 };
const onShops = shopList(settings.shops ?? []).filter(s => s.on);
let shops = onShops;
if (arg('--only')) shops = shops.filter(s => arg('--only').split(',').includes(s.id));

// ---- card indexes, by Pokémon name ----
const tracked = (await json('data/alert-cards.json', [])).map(p => ({ n: p.n, index: indexCards(p.cards) }));
const tcg = {}; // tracked card -> { ref: { vKey: "pid|sub" } }
for (const f of await readdir('data/tcgcsv').catch(() => [])) if (/^\d+\.json$/.test(f)) Object.assign(tcg, (await json('data/tcgcsv/' + f, {})).cards ?? {});
const names = new Map((await json('data/pokemon.json', [])).map(([id, n]) => [id, n]));
const big = await json('data/market/cards.json', []);
const bigByPid = new Map(big.map(c => [c.p, c]));
const bigIdx = new Map(); // Pokémon name -> index of 5 $+ cards (ids "p<productId>")
for (const c of big) for (const d of c.d) {
  const n = names.get(d); if (!n) continue;
  (bigIdx.get(n) ?? bigIdx.set(n, []).get(n)).push({ tcgdexId: 'p' + c.p, num: c.no, set: c.s.replace(/^[A-Z]{2,5}\d*[a-z]?\s*:\s*/, ''), name: c.n });
}
for (const [n, l] of bigIdx) bigIdx.set(n, indexCards(l));
const allNames = [...new Set([...tracked.map(p => p.n), ...bigIdx.keys()])].sort((a, b) => b.length - a.length);
const trackedIdx = new Map(tracked.map(p => [p.n, p.index]));

// Variant printing -> words the version reader knows.
const printing = s => s.replace(/reverse\s*holo(?:foil)?/i, ' reverse holo ').replace(/1st\s*edition/i, ' 1st ').replace(/holofoil/i, ' holo ');
// Sub-type of a 5 $+ card from the hints (TCGplayer names: Normal, Holofoil, Reverse Holofoil, 1st Edition Holofoil…).
function subOf(c, h) {
  const subs = Object.keys(c.v);
  const first = h.includes('1st'), rev = h.includes('reverse'), holo = h.includes('holo');
  const ok = subs.filter(s => /1st/i.test(s) === first && /reverse/i.test(s) === rev && (rev || first ? true : /holo/i.test(s) === holo || subs.length === 1));
  if (ok.length === 1) return ok[0];
  const pref = ok.filter(s => holo ? /holo/i.test(s) : !/holo/i.test(s));
  return pref.length === 1 ? pref[0] : null;
}

// Pokémon names by first word (fast candidate search in a title).
const byFirst = new Map();
for (const n of allNames) { const w = n.toLowerCase().split(/[\s.]/)[0]; (byFirst.get(w) ?? byFirst.set(w, []).get(w)).push(n); }
const candidates = low => { const out = new Set(); for (const w of low.split(/[^\p{L}\d'’-]+/u)) for (const n of byFirst.get(w) ?? []) if (low.includes(n.toLowerCase())) out.add(n); return [...out].sort((a, b) => b.length - a.length); };

// One product -> its card (sure match only), or null. Then each variant gives the version and the condition.
function matchProduct(product) {
  const title = product.title ?? '';
  if (excluded(title) || excluded(product.product_type ?? '') || gradeOf(title)) return null;
  for (const n of candidates(title.toLowerCase())) {
    const ti = trackedIdx.get(n), m1 = ti ? matchCard(title, n, ti) : null;
    if (m1?.q === 'S') return { c: m1.id };
    const bi = bigIdx.get(n), m2 = bi ? matchCard(title, n, bi) : null;
    if (m2?.q === 'S') return { pk: Number(m2.id.slice(1)) };
  }
  return null;
}
// Shop condition names: the usual ones, plus "Slightly Played" (= LP), "Played" alone and Face to Face "PL" (= MP, prudent).
const shopCond = s => /^\s*pl\s*$/i.test(s) ? 'MP' : /slightly played|\bsp\b/i.test(s) ? 'LP' : /(?<!lightly |moderately |heavily |slightly )\bplayed\b/i.test(s) && !/near mint/i.test(s) ? 'MP' : conditionFromTitle(s)?.k ?? null;
// Condition written in the description ("Card Condition: Never Played" at Poké Chalet; "Never Played" = NM).
const bodyCond = html => {
  const t = (html ?? '').replace(/<[^>]*>/g, ' ').match(/condition\s*:\s*([a-z][a-z -]{1,30})/i)?.[1] ?? '';
  return /never played/i.test(t) ? 'NM' : t ? shopCond(t) : null;
};
function identify(product, m, variant) {
  const vt = variant.title === 'Default Title' ? '' : variant.title ?? '';
  const h = versionHints(`${product.title} ${printing(vt)}`);
  const k = shopCond(vt) ?? (conditionFromTitle(product.title ?? ''))?.k ?? bodyCond(product.body_html) ?? null;
  if (m.c) {
    const ref = tcg[m.c]?.ref ?? {};
    const versions = Object.keys(ref).map(key => ({ key, label: key, custom: key.startsWith('b:') }));
    const vk = versionOf(h, versions).v?.key ?? null;
    return { c: m.c, h, vk, tk: vk ? ref[vk] ?? null : null, k };
  }
  const c = bigByPid.get(m.pk), sub = c && subOf(c, h);
  return sub ? { pk: c.p, sub, h, tk: `${c.p}|${sub}`, k } : null;
}

// ---- robots.txt ----
function robotsRules(txt) {
  const groups = []; let cur = null;
  for (const raw of (txt ?? '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
    const [k, ...r] = line.split(':'), v = r.join(':').trim(), key = k.trim().toLowerCase();
    if (key === 'user-agent') { if (!cur || cur.rules.length || cur.delay != null) groups.push(cur = { agents: [], rules: [], delay: null }); cur.agents.push(v.toLowerCase()); }
    else if (cur && (key === 'disallow' || key === 'allow')) cur.rules.push([key, v]);
    else if (cur && key === 'crawl-delay') cur.delay = Number(v);
  }
  const g = groups.find(x => x.agents.some(a => a !== '*' && 'pokecollect-personal'.includes(a))) ?? groups.find(x => x.agents.includes('*')) ?? { rules: [], delay: null };
  const re = p => new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
  return { delay: g.delay, allowed: path => {
    let best = null;
    for (const [k, p] of g.rules) if (p && re(p).test(path) && (!best || p.length > best[1].length || (p.length === best[1].length && k === 'allow'))) best = [k, p];
    return !best || best[0] === 'allow';
  } };
}

async function get(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    // Canadian market: GitHub runners are in the US, and a shop with Shopify Markets then answers with its US prices
    // (Hobbiesville: USD base, CAD converted for Canada). The cookie gives the prices a visitor in Canada sees.
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', Cookie: 'localization=CA; cart_currency=CAD' }, signal: AbortSignal.timeout(30000) }).catch(() => null);
    if (r && r.ok) return { ok: true, d: await r.json().catch(() => null) };
    if (r && (r.status === 429 || r.status === 503) && attempt === 0) { await sleep(30000); continue; }
    return { ok: false, status: r?.status ?? 'réseau' };
  }
}

// ---- previous data ----
const sealedOf = async f => { const b = await readFile(f).catch(() => null); return b ? unseal(b, PASS).catch(() => null) : null; };
const prevApp = await sealedOf('data/shops.bin') ?? { items: [] };
// --small: only the shops under SMALL products at their last reading (or never read yet), read every 4 hours.
const SMALL = 5000;
if (process.argv.includes('--small')) shops = shops.filter(s => !(prevApp.report?.[s.id]?.products >= SMALL));
console.log(`Boutiques lues : ${shops.length}`);
const hist = await sealedOf('data/shops-hist.bin') ?? { v: {}, stats: {} };
// v2 (8 December 2026): catalogues read in the Canadian market context. Prices read before (US prices for some shops)
// are dropped once, history included.
if (hist.ver !== 2) { hist.v = {}; hist.opp = {}; hist.stats = {}; hist.ver = 2; }
// « nouveau » only for shops already read before this run (a shop's first reading is not "new" offers).
const seenShops = new Set(Object.keys(hist.v).map(k => k.split('|')[0]));
// hist.v: { "shop|variantId": [price cents, day price set (n), first seen day, tcg cents at first seen | null, alerted price | null, available 0/1] }
const salesFile = await sealedOf('data/sales.bin');
const auc = new Map(); for (const x of salesFile?.sales ?? []) (auc.get(x.c) ?? auc.set(x.c, []).get(x.c)).push(x);
const refStats = (await json('data/ref-stats.json', { s: {} })).s;
const mkt = await json('data/market/history.json', { dates: [], s: {} });
const mktIdx = new Map(mkt.dates.map((d, i) => [dayN(d), i]));
const tcgAt = (key, n) => { const a = mkt.s[key]; if (!a) return null; for (let k = 0; k < 10; k++) { const i = mktIdx.get(n - k); if (i != null && a[i] != null) return a[i]; } return null; };
const tN = dayN(today);

// ---- report figures (tools/shops-report.mjs) ----
// Opportunity: in stock, delivered price 30 % or more under the TCGplayer reference (30-day median x condition, prudent
// when fragile), first day seen kept in hist.opp. Price that does not follow TCGplayer: TCGplayer moved 10 % or more
// since the offer was first seen, shop price unchanged since then.
hist.opp ??= {};
const rate = settings.rate ?? 1.4, SHIP = settings.shopShip ?? 10;
function track(st, key, shop, id, price, hv, tcgNow) {
  const big = id.pk ? bigByPid.get(id.pk)?.v?.[id.sub] : null;
  const x = id.c ? refStats[id.tk] : big ? [big[1], big[2], big[3]] : null;
  const mk = id.c ? (tcgNow != null ? tcgNow / 100 : null) : big ? big[0] / 100 : null; // market price today, US $
  if (x) {
    const c = coefs[id.k ?? 'LP'] ?? 0.7, med = x[0] / 100, lo = x[1] != null ? x[1] / 100 : Infinity;
    const ref = x[2] ? Math.min(Math.min(mk ?? med, med) * rate * c, lo * rate) : med * rate * c;
    if (delivered(price, shop, SHIP).total <= 0.7 * ref) { st.opp30++; hist.opp[key] ??= today; }
  }
  if (hv[3] && tcgNow && Math.abs(tcgNow / hv[3] - 1) >= 0.1) { st.moved++; if (hv[1] === hv[2]) st.stuck++; }
}

// ---- crawl ----
const items = [], alerts = [], report = {};
const keptShops = new Set();
for (const shop of shops) {
  const st = { pages: 0, products: 0, variants: 0, inStock: 0, matched: 0, noCond: 0, opp30: 0, moved: 0, stuck: 0, err: null };
  report[shop.id] = st;
  const at = new Date().toISOString(); // time this shop was read (shown as « lu il y a 3 h »)
  const robots = robotsRules(await fetch(shop.url + '/robots.txt', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) }).then(r => r.ok ? r.text() : '').catch(() => ''));
  const pause = Math.max(PAUSE, (robots.delay ?? 0) * 1000);
  await sleep(pause);
  let colls = shop.coll ?? [];
  if (!colls.length) { // added by me without a collection: the biggest "Pokémon singles" one
    const c = await get(shop.url + '/collections.json?limit=250'); await sleep(pause);
    colls = (c.d?.collections ?? []).filter(x => /pok/i.test(x.handle + x.title) && /single|unit|carte/i.test(x.handle + ' ' + x.title))
      .sort((a, b) => (b.products_count ?? 0) - (a.products_count ?? 0)).slice(0, 1).map(x => x.handle);
    if (!colls.length) { st.err = 'pas de collection Pokémon à l’unité trouvée'; continue; }
  }
  const seenP = new Set();
  outer: for (const coll of colls) {
    const path = `/collections/${coll}/products.json`;
    if (!robots.allowed(path)) { st.err = 'interdit par robots.txt'; break; }
    for (let page = 1; page <= MAX_PAGES; page++) {
      const r = await get(`${shop.url}${path}?limit=250&page=${page}`);
      st.pages++;
      await sleep(pause);
      if (!r.ok) { st.err = `HTTP ${r.status} page ${page}`; break outer; }
      const list = r.d?.products ?? [];
      for (const p of list) {
        if (seenP.has(p.id)) continue; seenP.add(p.id); st.products++;
        const m = matchProduct(p);
        if (!m) { st.variants += (p.variants ?? []).length; continue; }
        for (const v of p.variants ?? []) {
          st.variants++;
          const price = Number(v.price);
          if (!(price > 0)) continue;
          const id = identify(p, m, v);
          const key = `${shop.id}|${v.id}`, cents = Math.round(price * 100), h0 = hist.v[key];
          if (!id) continue;
          st.matched++; if (!id.k) st.noCond++;
          // History: price, day it was set, first seen, TCGplayer at first seen, alerted price, available.
          const tcgNow = id.tk ? tcgAt(id.tk, tN) : null;
          const hv = h0 && h0[0] === cents ? [cents, h0[1], h0[2], h0[3], h0[4], v.available ? 1 : 0] : [cents, tN, h0?.[2] ?? tN, h0?.[3] ?? tcgNow, h0?.[4] ?? null, v.available ? 1 : 0];
          hist.v[key] = hv;
          if (!v.available) continue;
          st.inStock++;
          track(st, key, shop, id, price, hv, tcgNow);
          // "Prix pas à jour": same price for 60 days or more while TCGplayer rose 30 % or more since that day.
          let up = null;
          if (id.tk && tN - hv[1] >= 60) { const then = tcgAt(id.tk, hv[1]); if (then && tcgNow) { const pct = Math.round((tcgNow - then) / then * 100); if (pct >= 30) up = pct; } }
          const img = p.images?.[0]?.src ?? p.image?.src ?? null;
          const it = { s: shop.id, u: `${p.handle}?variant=${v.id}`, t: p.title.slice(0, 120), i: img ? img.replace(/\?.*$/, '') : null, p: price,
            ...(id.c ? { c: id.c, h: id.h } : (() => { const c = bigByPid.get(id.pk); return { pk: id.pk, sub: id.sub, n: c.n, sn: c.s, no: c.no, im: c.i, rv: c.v[id.sub] }; })()), k: id.k, d: hv[1], at, ...(up != null ? { up } : {}), ...(!h0 && seenShops.has(shop.id) ? { nw: 1 } : {}) };
          items.push(it);
          // Alert: my missing version, new in stock or cheaper than last time, 30 % or more under the reference.
          const card = id.c ? missing.cards?.[id.c] : null;
          if (card && (!h0 || !h0[5] || cents < h0[0]) && hv[4] !== cents) {
            const versions = card.v.map(([key, label, custom, miss, usd, k, typed]) => ({ key, label, custom: !!custom, miss: !!miss, usd, k: k ?? null, typed }));
            const vv = alertVersion(versionOf(id.h, versions), versions); // written version, or cheapest plausible (à confirmer)
            if (vv) {
              vv.sales = versionSales(vv.typed, auc.get(id.c), vv.key, versions);
              const dl = delivered(price, shop, SHIP);
              const e = { v: vv, total: dl.total, k: id.k };
              const L = levels(e, refStats, settings, coefs, Math.max(30, settings.pct ?? 25), settings.min ?? 20);
              if (L?.lvl && L.a?.diff != null && L.a.diff <= -30) {
                hv[4] = cents;
                alerts.push({ lv: L.lvl === 'check' ? 1 : 0, tooGood: !!L.tooGood, name: card.name, ver: vv.label, k: id.k, shop: shop.name, total: Math.round(dl.total * 100) / 100,
                  shipKnown: dl.known, pick: shop.pickOn && shop.pick ? shop.pick : null, diff: Math.round(-L.a.diff), ref: Math.round(L.a.ref * 100) / 100, src: L.src,
                  url: `${shop.url}/products/${it.u}`, img: it.i, drop: !!h0 && h0[5] === 1 && cents < h0[0] });
              }
            }
          }
        }
      }
      if (list.length < 250) break;
    }
  }
  if (!st.err || st.inStock) keptShops.add(shop.id);
  console.log(`${shop.name.replace(/[^\w ]/g, '')} : ${st.pages} pages, ${st.products} produits, ${st.matched} variantes reconnues, ${st.inStock} en stock, ${st.noCond} sans état reconnu${st.err ? ` · arrêt : ${st.err}` : ''}`);
}
// A shop that failed today keeps yesterday's listings (shown with their date).
// A shop not read in this run (--only / --small) keeps its last listings too.
const carried = prevApp.items.filter(x => x.at && !keptShops.has(x.s) && onShops.some(s => s.id === x.s)); // no read time = before v2: dropped
for (const [id, r] of Object.entries(prevApp.report ?? {})) if (!report[id] && onShops.some(s => s.id === id)) report[id] = r;
const all = [...items, ...carried];
// History kept 180 days after a price was last set.
for (const [k, v] of Object.entries(hist.v)) if (tN - v[1] > 180 && !v[5]) delete hist.v[k];
for (const [k, d] of Object.entries(hist.opp)) if (tN - dayN(d) > 60) delete hist.opp[k];
// Weekly stats for the report (opportunities 30 % or more under the reference are counted by the report script).
hist.stats[today] = Object.assign(hist.stats[today] ?? {}, Object.fromEntries(Object.entries(report).filter(([id]) => shops.some(x => x.id === id)).map(([id, s]) => [id, [s.products, s.matched, s.inStock, s.opp30, s.moved, s.stuck]])));

await writeFile('data/shops.bin', await seal({ updated: new Date().toISOString(), report, items: all }, PASS));
await writeFile('data/shops-hist.bin', await seal(hist, PASS));
await mkdir('tools/.cache', { recursive: true });
await writeFile('tools/.cache/shop-alerts.json', JSON.stringify(alerts.slice(0, 30)));
console.log(`Total : ${items.length} offres en stock reconnues (${carried.length} reprises d'hier), ${alerts.length} alertes.`);
