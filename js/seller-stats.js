// Vendeurs: per-seller figures (no listing kept), shared by tools/sellers.mjs (built after each collection) and the
// app (js/sellers.js). One "day" = the last collection snapshot of that day:
//   n  Pokémon listings read (all)          s  listings recognised for sure       m  of them on my missing versions
//   mo my missing at or under the reference  r  buy-it-now listings with a reliable reference (no "peu de données")
//   h  { bin: count } ratio price (shipping included) / reference for the condition, bins of 0.05 (60 = 3.0 or more)
//   u  ratio under 1                         u25 ratio 0.75 or less (25 % or more under)
//   fx buy-it-now  au auctions  of best offer accepted   sp { $: count } shipping in whole CA$ (30 = 30 or more)
//   et { "SM|reverse": count } era and version type    fb feedback %   fs feedback score
// No import: used in node and in the browser.

export const KEEP_SURE = 20, KEEP_MISSING = 3, MIN_RELIABLE = 10;
export const newAgg = () => ({ n: 0, s: 0, m: 0, mo: 0, r: 0, h: {}, u: 0, u25: 0, fx: 0, au: 0, of: 0, sp: {}, et: {} });
const inc = (o, k, by = 1) => { o[k] = (o[k] ?? 0) + by; };

// x: { auction, offer, ship (CA$ or null), ratio (null when no reliable reference), mine, mineOk, era, type }
export function addListing(a, x) {
  a.s++;
  if (x.auction) a.au++; else a.fx++;
  if (x.offer) a.of++;
  if (x.mine) { a.m++; if (x.mineOk) a.mo++; }
  if (!x.auction && x.ship != null) inc(a.sp, Math.min(30, Math.round(x.ship)));
  if (x.era || x.type) inc(a.et, `${x.era ?? '?'}|${x.type ?? '?'}`);
  if (!x.auction && x.ratio != null) {
    a.r++;
    inc(a.h, Math.min(60, Math.floor(x.ratio / 0.05)));
    if (x.ratio < 1) a.u++;
    if (x.ratio <= 0.75) a.u25++;
  }
}
export const useful = a => a.s >= KEEP_SURE || a.m >= KEEP_MISSING;

const histMedian = h => {
  const e = Object.entries(h).map(([b, n]) => [Number(b), n]).sort((a, b) => a[0] - b[0]);
  const tot = e.reduce((s, [, n]) => s + n, 0);
  let acc = 0;
  for (const [b, n] of e) { acc += n; if (acc >= tot / 2) return b >= 60 ? 3 : (b + 0.5) * 0.05; }
  return null;
};

const countMedian = o => {
  const e = Object.entries(o).map(([k, n]) => [Number(k), n]).sort((a, b) => a[0] - b[0]);
  const tot = e.reduce((s, [, n]) => s + n, 0);
  let acc = 0;
  for (const [k, n] of e) { acc += n; if (acc >= tot / 2) return k; }
  return null;
};

// days: { 'YYYY-MM-DD': { seller: agg } } -> indicators of one seller over the last 30 days.
// Counts (listings, my missing) = latest snapshot; ratio, % and the rest = all snapshots of 30 days together.
export function summarize(days, id) {
  const dates = Object.keys(days).sort();
  const snaps = dates.map(d => days[d][id]).filter(Boolean);
  if (!snaps.length) return null;
  const last = snaps[snaps.length - 1], all = newAgg();
  for (const a of snaps) {
    for (const k of ['r', 'u', 'u25', 'fx', 'au', 'of', 's']) all[k] += a[k] ?? 0;
    for (const k of ['h', 'sp', 'et']) for (const [b, n] of Object.entries(a[k] ?? {})) inc(all[k], b, n);
  }
  const enough = last.r >= MIN_RELIABLE;
  const median = enough ? histMedian(all.h) : null;
  const under = enough && all.r ? all.u / all.r * 100 : null, under25 = enough && all.r ? all.u25 / all.r * 100 : null;
  const ship = countMedian(all.sp);
  const top = Object.entries(all.et).sort((a, b) => b[1] - a[1])[0];
  const good = enough && median <= 1 && under > 30 && last.m >= 5;
  return { id, n: last.n, s: last.s, m: last.m, mo: last.mo, r: last.r, enough, median, under, under25,
    fixedPct: all.s ? all.fx / all.s * 100 : null, offerPct: all.s ? all.of / all.s * 100 : null, ship,
    top: top ? { era: top[0].split('|')[0], type: top[0].split('|')[1], pct: top[1] / Math.max(1, all.s) * 100 } : null,
    fb: last.fb ?? null, fs: last.fs ?? null, good, days: snaps.length };
}

// Ranking: my missing cards at or under the reference first, then the lowest median ratio.
export const rank = list => list.sort((a, b) => b.mo - a.mo || (a.median ?? 9) - (b.median ?? 9) || b.m - a.m);
