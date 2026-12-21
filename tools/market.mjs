// Market movers: biggest TCGplayer price drops / rises over the whole English Pokémon catalogue (category 3).
//   data/market/history.json   { dates: [...], s: { "<productId>|<subTypeName>": [cents | null per date] } }
//                              one point per day for the last 100 days, one per week before that (kept 1 year)
//   data/market-movers.json    what the "Marché" tab reads (top drops / rises per period + the tracked cards)
// Prices come from the daily tcgcsv download (tools/tcgcsv-fetch.mjs, already done by tools/tcgcsv.mjs in the same
// job) and, for missing days, from tcgcsv's immutable daily archives (one archive per missing day, max 10 per run;
// --backfill: every missing day of the last 100). Never called from the app.
// Usage: node tools/market.mjs [--backfill] [--cache <dir>]   (--cache keeps the archives' prices for local tests)
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { syncTcgcsv, readGroup, lastUpdated } from './tcgcsv-fetch.mjs';
import { wantedKeys, knownDates, addPoint } from './history.mjs';

const UA = 'PokeCollect-personal/1.0 (personal card collection tracker)';
const HIST = 'data/market/history.json', OUT = 'data/market-movers.json', TMP = 'tools/.cache/market-archive';
const DAILY = 100, KEEP = 365, MIN_KEEP = 400, MIN_PRICE = 500, TOP = 200, TOP_THIN = 50;
const SEVEN = process.env.SEVENZIP || '7z';
const backfill = process.argv.includes('--backfill');
const cacheDir = process.argv.includes('--cache') ? process.argv[process.argv.indexOf('--cache') + 1] : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const json = async (f, d) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return d; } };
const day = s => Math.round(Date.parse(s + 'T00:00:00Z') / 864e5);
const dateOf = n => new Date(n * 864e5).toISOString().slice(0, 10);
const cents = v => v == null ? null : Math.round(v * 100);
const SKIP_GROUP = /JP Exclusive|Southeast Asia|Japanese|Chinese|Korean/i;
const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };

// ---- Today ----
const updated = await lastUpdated(), today = updated.slice(0, 10);
const hist = await json(HIST, { dates: [], s: {} });
const old = await json(OUT, null);
if (!backfill && old?.date === today && hist.dates.includes(today)) { console.log(`Marché déjà calculé pour le ${today}.`); process.exit(0); }
const { groups } = await syncTcgcsv();
const groupOf = new Map(groups.map(g => [g.groupId, g]));
const product = new Map(), price = new Map(), low = new Map();
for (const g of groups) {
  if (SKIP_GROUP.test(g.name)) continue;
  const d = await readGroup(g.groupId).catch(() => null);
  if (!d) continue;
  for (const p of d.products) {
    const ext = Object.fromEntries((p.extendedData ?? []).map(e => [e.name, e.value]));
    if (ext.Number) product.set(p.productId, { p, g, num: ext.Number, rarity: ext.Rarity ?? '' }); // cards only (no sealed)
  }
  for (const r of d.prices) {
    if (!product.has(r.productId)) continue;
    const k = `${r.productId}|${r.subTypeName}`, m = r.marketPrice ?? r.midPrice;
    if (m != null) price.set(k, cents(m));
    if (r.lowPrice != null) low.set(k, cents(r.lowPrice));
  }
}
console.log(`Catalogue : ${product.size} cartes, ${price.size} prix (${today})`);

function setPoint(date, prices) {
  let i = hist.dates.indexOf(date);
  if (i < 0) {
    i = hist.dates.findIndex(d => d > date); if (i < 0) i = hist.dates.length;
    hist.dates.splice(i, 0, date);
    for (const a of Object.values(hist.s)) a.splice(i, 0, null);
  }
  for (const [k, v] of prices) {
    if (!price.has(k)) continue; // only cards still in the catalogue
    (hist.s[k] ??= hist.dates.map(() => null))[i] = v;
  }
}
setPoint(today, price);

// ---- Missing days (tcgcsv archives) ----
async function archive(date) {
  if (cacheDir) { const c = await json(`${cacheDir}/${date}.json`, null); if (c) return c; }
  await rm(TMP, { recursive: true, force: true }); await mkdir(TMP, { recursive: true });
  let buf = null;
  for (let i = 0; i < 4 && !buf; i++) {
    try {
      const r = await fetch(`https://tcgcsv.com/archive/tcgplayer/prices-${date}.ppmd.7z`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(120000) });
      if (r.status === 404) break;
      if (!r.ok) throw new Error(r.status);
      buf = Buffer.from(await r.arrayBuffer());
    } catch (e) { console.log(`  ${date}: ${e.message}, nouvel essai`); await sleep(10000 * (i + 1)); }
  }
  if (!buf) return null;
  await writeFile(`${TMP}/a.7z`, buf);
  execFileSync(SEVEN, ['x', '-y', `-o${TMP}`, `${TMP}/a.7z`, `${date}/3/*`, '-r'], { stdio: 'ignore' });
  const out = {}, root = `${TMP}/${date}/3`;
  for (const gid of await readdir(root).catch(() => [])) {
    let d; try { d = JSON.parse(await readFile(`${root}/${gid}/prices`, 'utf8')); } catch { continue; }
    for (const r of Array.isArray(d) ? d : d.results ?? []) {
      const m = r.marketPrice ?? r.midPrice;
      if (m != null) out[`${r.productId}|${r.subTypeName}`] = cents(m);
    }
  }
  await rm(TMP, { recursive: true, force: true });
  if (cacheDir) { await mkdir(cacheDir, { recursive: true }); await writeFile(`${cacheDir}/${date}.json`, JSON.stringify(out)); }
  console.log(`${date}: archive ${(buf.length / 1e6).toFixed(1)} Mo`);
  await sleep(3000); // gentle with tcgcsv (one 429 seen at 2 s)
  return out;
}
{
  const t = day(today), have = new Set(hist.dates), missing = [];
  for (let n = t - 1; n > t - DAILY; n--) if (!have.has(dateOf(n))) missing.push(dateOf(n));
  const todo = backfill ? missing : missing.slice(0, 10);
  const tracked = await knownDates(), wanted = todo.some(d => !tracked.has(d)) ? await wantedKeys() : null;
  let got = 0;
  for (const date of todo) {
    const a = await archive(date);
    if (!a) { console.log(`${date}: archive absente`); continue; }
    const m = new Map(Object.entries(a));
    setPoint(date, m);
    if (!tracked.has(date)) await addPoint(date, new Map([...m].map(([k, v]) => [k, v / 100])), wanted); // tracked history too
    got++;
  }
  console.log(`Jours manquants : ${missing.length}, ${got} rattrapés`);
}

// ---- Compact: daily for 100 days, then one point per week, dropped after a year ----
{
  const t = day(today), keep = [], seenWeek = new Set();
  hist.dates.forEach((d, i) => {
    const n = day(d);
    if (t - n >= KEEP) return;
    if (t - n < DAILY) { keep.push(i); return; }
    const w = Math.floor((n + 3) / 7); // weeks starting on Monday
    if (!seenWeek.has(w)) { seenWeek.add(w); keep.push(i); }
  });
  hist.dates = keep.map(i => hist.dates[i]);
  for (const [k, a] of Object.entries(hist.s)) {
    const b = keep.map(i => a[i]);
    // Series never worth 4 $ US or more in the kept window: dropped (the tab starts at 5 $).
    if (!price.has(k) || !b.some(v => v != null && v >= MIN_KEEP)) delete hist.s[k]; else hist.s[k] = b;
  }
}
await mkdir('data/market', { recursive: true });
await writeFile(HIST, '{"dates":' + JSON.stringify(hist.dates) + ',"s":{\n'
  + Object.entries(hist.s).map(([k, a]) => JSON.stringify(k) + ':' + JSON.stringify(a)).join(',\n') + '\n}}\n');

// ---- Movers ----
// Era from the TCGplayer group: its prefix when it has one, else its release date.
const ERAS = [['2003-07-01', 'WOTC'], ['2007-05-01', 'EX'], ['2010-02-01', 'DP'], ['2011-04-01', 'HGSS'], ['2014-02-01', 'BW'],
  ['2017-02-01', 'XY'], ['2020-02-01', 'SM'], ['2023-03-15', 'SWSH'], ['2025-09-01', 'SV'], ['9999', 'ME']];
function eraOf(g) {
  const m = g.name.match(/^(SWSH|SV|SM|XY|BW|HGSS|DP|ME)\d*[a-z]?\s*[:-]/i);
  if (m) return m[1].toUpperCase();
  const d = (g.publishedOn ?? '').slice(0, 10) || '2000-01-01';
  return ERAS.find(([until]) => d < until)[1];
}
const ULTRA = /ultra|secret|hyper|illustration|rainbow|shiny|ace spec|double rare|amazing|radiant|prism|lv\.? ?x|legend|prime|break|\b(ex|gx|v|vmax|vstar)\b|star/i;
function typesOf(e, sub) {
  let t = '';
  if (/promo/i.test(e.g.name) || /promo/i.test(e.rarity) || /[([].+[)\]]/.test(e.p.name.replace(/\s*-\s*[\w/]+$/, '').replace(/\((\w{0,4}\d+[a-z]?)\)/gi, ''))) t += 'p';
  if (/reverse/i.test(sub)) t += 'r'; else if (/holo/i.test(sub)) t += 'h';
  if (ULTRA.test(e.rarity)) t += 'u';
  return t;
}
// Pokémon named in the product (for "Seulement mes listes"); a longer name containing it wins (Mew / Mewtwo).
const pokemon = await json('data/pokemon.json', []);
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const words = pokemon.map(([id, n]) => [id, n, new RegExp(`(^|[^\\p{L}])${esc(n)}($|[^\\p{L}\\d])`, 'iu')]);
function dexOf(name) {
  const hits = words.filter(([, , re]) => re.test(name));
  return hits.filter(([, n]) => !hits.some(([, m]) => m !== n && m.length > n.length && m.includes(n))).map(([id]) => id);
}

const t = day(today), dayIdx = new Map(hist.dates.map((d, i) => [day(d), i]));
const win = (a, end) => { const v = []; for (let n = end - 6; n <= end; n++) { const i = dayIdx.get(n); if (i != null && a[i] != null) v.push(a[i]); } return v; };
const trackedKeys = new Set([...(await wantedKeys()).values()].flatMap(s => [...s]));
const rows = [];
for (const [k, a] of Object.entries(hist.s)) {
  const now = win(a, t);
  if (now.length < 4) continue;
  const cur = median(now), last = price.get(k) ?? now[now.length - 1];
  if (cur < MIN_PRICE || last < MIN_PRICE) continue;
  const ch = {};
  for (const P of [7, 30, 90]) {
    const before = win(a, t - P);
    if (before.length < 3) continue;
    const o = median(before), pct = Math.round((cur - o) / o * 1000) / 10;
    // Isolated spike: today's price is already back near its old level.
    if (Math.abs(pct) >= 10 && Math.abs(last - o) / o < 0.05) continue;
    ch[P] = pct;
  }
  if (!Object.keys(ch).length) continue;
  // "Peu de données": the same price for the last 14 days (no sale), or hardly ever a different price in 90 days.
  const recent = []; for (let n = t - 13; n <= t; n++) { const i = dayIdx.get(n); if (i != null && a[i] != null) recent.push(a[i]); }
  const span = []; for (let n = t - 89; n <= t; n++) { const i = dayIdx.get(n); if (i != null && a[i] != null) span.push(a[i]); }
  // Also: the price changed fewer than 6 times in 90 days (a few sales make the whole move), or an extreme move (-90 % or +500 %).
  let changes = 0; for (let i = 1; i < span.length; i++) if (span[i] !== span[i - 1]) changes++;
  const thin = (recent.length >= 10 && new Set(recent).size === 1) || changes < Math.min(6, span.length / 10)
    || Object.values(ch).some(p => p <= -90 || p >= 500);
  const lo = low.get(k), spread = lo != null && last ? Math.round(Math.abs(last - lo) / last * 100) : null;
  const [pid, sub] = k.split('|'), e = product.get(Number(pid));
  const spark = []; for (let n = t - 84; n <= t; n += 7) { const v = win(a, n); spark.push(v.length ? median(v) : null); }
  rows.push({ k, e, sub, cur, last, lo, spread, thin, ch, spark, mine: trackedKeys.has(k) });
}
const reliable = r => !r.thin && !(r.spread != null && r.spread >= 40);
const pick = new Set(), lists = {};
for (const P of [7, 30, 90]) {
  lists[P] = {};
  for (const dir of ['down', 'up']) {
    const s = rows.filter(r => r.ch[P] != null && (dir === 'down' ? r.ch[P] <= -1 : r.ch[P] >= 1))
      .sort((x, y) => dir === 'down' ? x.ch[P] - y.ch[P] : y.ch[P] - x.ch[P]);
    const top = [...s.filter(reliable).slice(0, TOP), ...s.filter(r => !reliable(r)).slice(0, TOP_THIN)];
    top.forEach(r => pick.add(r));
    lists[P][dir] = top.map(r => r.k);
  }
}
rows.filter(r => r.mine).forEach(r => pick.add(r)); // the tracked cards always ("Seulement mes listes / manquantes")
const out = [...pick].map(r => {
  const o = { k: r.k, n: r.e.p.name, s: r.e.g.name, no: r.e.num, r: r.e.rarity, e: eraOf(r.e.g), t: typesOf(r.e, r.sub), v: r.sub,
    p: r.cur, l: r.last, img: r.e.p.imageUrl, d: dexOf(r.e.p.name), g: r.spark };
  for (const P of [7, 30, 90]) if (r.ch[P] != null) o['c' + P] = r.ch[P];
  if (r.lo != null) o.lo = r.lo;
  if (r.spread != null) o.sp = r.spread;
  if (r.thin) o.th = 1;
  if (r.mine) o.m = 1;
  return o;
});
await writeFile(OUT, JSON.stringify({ date: today, updated, source: 'TCGplayer via tcgcsv.com', minPrice: MIN_PRICE / 100, rows: out, lists }));
console.log(`Marché : ${rows.length} séries avec un mouvement, ${out.length} gardées, historique ${hist.dates.length} dates / ${Object.keys(hist.s).length} séries`);

// ---- Index of the Pokémon cards worth 5 $ or more, for the shops (tools/shops.mjs, "toutes les cartes ≥ 5 $") ----
// data/market/cards.json [{ p: productId, n: name, s: set, no: number, d: [dexIds], i: image, v: { sub: [market, median 30 d,
// lowest listing | null, fragile 0/1] } }] (US cents). Fragile: same rules as data/ref-stats.json.
{
  const byPid = new Map();
  for (const [k, a] of Object.entries(hist.s)) {
    const cur = price.get(k);
    if (cur == null || cur < MIN_PRICE) continue;
    const [pid, sub] = k.split('|'), e = product.get(Number(pid));
    if (!e) continue;
    const d = dexOf(e.p.name);
    if (!d.length) continue;
    const m30 = []; for (let n = t - 29; n <= t; n++) { const i = dayIdx.get(n); if (i != null && a[i] != null) m30.push(a[i]); }
    const span = []; for (let n = t - 89; n <= t; n++) { const i = dayIdx.get(n); if (i != null && a[i] != null) span.push(a[i]); }
    let changes = 0; for (let i = 1; i < span.length; i++) if (span[i] !== span[i - 1]) changes++;
    const recent = span.slice(-14), lo = low.get(k) ?? null;
    const fragile = (recent.length >= 10 && new Set(recent).size === 1) || changes < 6 || (lo != null && (cur - lo) / cur >= 0.4);
    const o = byPid.get(pid) ?? { p: Number(pid), n: e.p.name, s: e.g.name, no: e.num, d, i: e.p.imageUrl, v: {} };
    o.v[sub] = [cur, m30.length ? median(m30) : cur, lo, fragile ? 1 : 0];
    byPid.set(pid, o);
  }
  await writeFile('data/market/cards.json', JSON.stringify([...byPid.values()]));
  console.log(`Index des cartes à 5 $ ou plus (boutiques) : ${byPid.size} cartes.`);
}

// ---- Reliability of the TCGplayer price of my cards (alerts: "affaire fiable" or "à vérifier") ----
// data/ref-stats.json { date, s: { "pid|sub": [median 30 days, lowest TCGplayer listing today, fragile 0/1] } } (cents)
// Fragile = the lowest listing is 40 % or more under the market price, or the price changed fewer than 6 times in
// 90 days, or it has not moved for 14 days (few sales). From data/history/ (every tracked card, any price).
{
  const stats = {};
  for (const f of await readdir('data/history').catch(() => [])) {
    const h = await json(`data/history/${f}`, null);
    if (!h) continue;
    const idx = new Map(h.dates.map((d, i) => [day(d), i]));
    for (const [k, a] of Object.entries(h.s)) {
      const pts = n0 => { const v = []; for (let n = t - n0 + 1; n <= t; n++) { const i = idx.get(n); if (i != null && a[i] != null) v.push(Math.round(a[i] * 100)); } return v; };
      const m30 = pts(30), m90 = pts(90), m14 = pts(14);
      if (!m30.length) continue;
      const med = median(m30), cur = price.get(k) ?? m30[m30.length - 1], lo = low.get(k) ?? null;
      let changes = 0; for (let i = 1; i < m90.length; i++) if (m90[i] !== m90[i - 1]) changes++;
      const fragile = (lo != null && cur && (cur - lo) / cur >= 0.4) || changes < Math.min(6, m90.length / 10)
        || (m14.length >= 10 && new Set(m14).size === 1);
      stats[k] = [med, lo, fragile ? 1 : 0];
    }
  }
  // Reference fixed by hand (data/ref-overrides.json, US $ NM): used as a solid 30-day median.
  for (const [k, o] of Object.entries((await json('data/ref-overrides.json', { s: {} })).s ?? {}))
    if (o?.nm > 0) stats[k] = [Math.round(o.nm * 100), null, 0];
  await writeFile('data/ref-stats.json', JSON.stringify({ date: today, s: stats }));
  console.log(`Fiabilité des prix : ${Object.keys(stats).length} séries, ${Object.values(stats).filter(x => x[2]).length} fragiles`);
}
