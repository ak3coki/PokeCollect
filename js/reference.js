// Reference price of a card version (card sheet, Annonces; the Worker applies the same rules in js/alert-levels.js).
//   1. eBay sales of the last 30 days (auctions caught by the Worker + sales typed on the card sheet), at least 3:
//      each sale brought back to Near Mint with my condition coefficients, median, then x the wanted condition
//      (a condition with 3 sales or more of its own: its own median).
//   2. Else the 30-day median of the TCGplayer market price (data/ref-stats.json, built every night) x condition.
//   3. Else today's known price (TCGplayer, manual, Dex) x condition.
// "Peu de données": fewer than 3 eBay sales and a fragile TCGplayer price (cheapest listing 40 % or more under the
// market, price changed fewer than 6 times in 90 days, or frozen for 14 days). Then the prudent reference is used to
// judge a listing: lowest of today's market x condition, the 30-day median x condition and the cheapest TCGplayer
// listing (any condition already: no condition coefficient on it).
import { getState } from './store.js';
import { priceInfo } from './collection.js';
import { ebayRef } from './alert-levels.js';

let stats = null, loading = null;
export function loadRefStats() {
  const get = f => fetch(new URL('../data/' + f, import.meta.url)).then(r => r.ok ? r.json() : { s: {} }).catch(() => ({ s: {} }));
  // References fixed by hand (data/ref-overrides.json, US $ NM) win over the TCGplayer statistics.
  loading ??= Promise.all([get('ref-stats.json'), get('ref-overrides.json')]).then(([d, o]) => {
    stats = d.s ?? {};
    for (const [k, v] of Object.entries(o.s ?? {})) if (v?.nm > 0) stats[k] = [Math.round(v.nm * 100), null, 0];
    return stats;
  });
  return loading;
}
export const refStatsReady = () => stats != null;

// TCGplayer series of a version ("productId|finish").
export const tcgKey = (card, v) => (v.custom ? (v.tcg?.p && v.tcg?.sub ? `${v.tcg.p}|${v.tcg.sub}` : null) : card.tcg?.ref?.[v.key]) ?? null;

// eBay sales of a version: [{ p: total CA$, k: condition, d: 'YYYY-MM-DD', m: 1 if typed by hand }].
// Sources are plugged in by other modules (typed sales, auctions caught by the Worker).
const salesSources = [];
export const addSalesSource = fn => salesSources.push(fn);
export const salesOf = (card, v) => salesSources.flatMap(fn => fn(card, v) ?? []);

const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const DAY = 864e5;

// { cad: reference for this condition (prudent one when "peu de données"), nm, src, n, manual, thin, median, prudent }
// TCGplayer reference from its 30-day stats x = [median, lowest listing | null, fragile 0/1] (US cents), today's
// market price in US $ (or null). Also used for the shops' 5 $+ cards (js/shops-tab.js).
export function statsRef(x, today, cond = 'LP') {
  const set = getState().settings, coefs = set.conditionCoefficients, rate = set.usdToCad || 1.4;
  const c = coefs[cond ?? 'LP'] ?? 0.7;
  const med = x[0] / 100, lo = x[1] != null ? x[1] / 100 : null, fragile = !!x[2];
  const nm = med * rate;
  if (!fragile) return { cad: nm * c, nm, thin: false, src: 'TCGplayer médiane 30 j' };
  const byCond = Math.min(today ?? med, med) * rate * c, low = lo != null ? lo * rate : Infinity;
  const cad = Math.min(byCond, low);
  return { cad, nm: cad / c, median: nm, prudent: cad, thin: true,
    src: 'réf. prudente (' + (cad === low ? 'annonce TCGplayer la moins chère, tous états' : 'TCGplayer × état') + ') · médiane 30 j NM ' + nm.toFixed(2) + ' CA$' };
}

export function reference(card, v, cond = 'LP') {
  const set = getState().settings, coefs = set.conditionCoefficients, rate = set.usdToCad || 1.4;
  const coef = c => coefs[c ?? 'LP'] ?? 0.7;
  const since = new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10);
  const sales = salesOf(card, v).filter(s => s.d >= since && s.p > 0);
  const eb = ebayRef(sales, cond, coefs);
  if (eb) return { cad: eb.cad, nm: eb.nm, n: eb.n, manual: eb.manual, thin: false, src: eb.src };
  const info = priceInfo(card, v), x = stats?.[tcgKey(card, v)];
  const today = info?.usd ?? null;
  if (x) return { ...statsRef(x, today, cond), n: sales.length };
  if (today == null) return null;
  return { cad: today * rate * coef(cond), nm: today * rate, n: sales.length, thin: false,
    src: info.source === 'TCGplayer' ? 'TCGplayer du jour' : info.source === 'manuel' ? 'ton prix manuel' : 'export Dex' };
}
