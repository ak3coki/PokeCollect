// Alert levels, shared by the Worker (worker/src/index.js) and tools/alert-sim.mjs.
import { assess, versionOf } from './listing-match.js';

const cad = v => 'CA$' + (v < 100 ? v.toFixed(2) : Math.round(v));
const judgeAt = (e, tcg, coefs, pct) => assess({ total: e.total, tcg, cond: e.k, coefs, dealPct: pct,
  auction: false, graded: false, versionKnown: true, maxCAD: null });

const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// eBay reference (also used by the app, js/reference.js): sales of the last 30 days, at least 3. Each sale brought
// back to Near Mint with the condition coefficients, median, x the wanted condition; a condition with 3 sales or more
// of its own: its own median. sales: [{ p: total CA$, k: condition, d: 'YYYY-MM-DD', m: 1 if typed by hand }].
export function ebayRef(sales, cond, coefs, now = Date.now()) {
  const coef = c => coefs[c ?? 'LP'] ?? 0.7;
  const since = new Date(now - 30 * 864e5).toISOString().slice(0, 10);
  const s = (sales ?? []).filter(x => x.d >= since && x.p > 0);
  if (s.length < 3) return null;
  const own = s.filter(x => (x.k ?? 'LP') === (cond ?? 'LP'));
  const nm = median(s.map(x => x.p / coef(x.k)));
  const cad = own.length >= 3 ? median(own.map(x => x.p)) : nm * coef(cond);
  const manual = s.filter(x => x.m).length;
  return { cad, nm, n: s.length, manual, src: 'eBay vendus · ' + s.length + ' ventes' + (manual ? ` (dont ${manual} saisie${manual > 1 ? 's' : ''})` : '') };
}

// Sales of one version for the Worker: typed on the card sheet (synced tuple index 6: [[total, condition, date]])
// + auctions caught by the Worker for that card ([{ h: version hints, p, k, d }]), version picked like a listing.
export function versionSales(typed, auctions, key, versions) {
  return [...(typed ?? []).map(([p, k, d]) => ({ p, k, d, m: 1 })),
    ...(auctions ?? []).filter(x => versionOf(x.h ?? [], versions).v?.key === key).map(x => ({ p: x.p, k: x.k, d: x.d }))];
}

// Two alert levels:
//   "ok"    solid reference (TCGplayer price not fragile): 30-day median x condition, usual thresholds.
//   "check" fragile reference (thin market): prudent reference = lowest of today's market, 30-day median and the
//           cheapest TCGplayer listing, x condition; only the % threshold. Low-priority notification "⚠️ marché mince".
// "old" = the former rule (today's market price x condition), to log the alerts that no longer go out.
// "check" also needs, by default, 10 CA$ under the reference and a listing of 15 CA$ or more (Réglages > Alertes).
// "Too good" (80 % or more under the reference): never blocked, sent as "check" with "⚠️ trop beau" (listing >= 15 CA$).
// No price at all for the version (no TCGplayer product): "check" with "pas de prix de référence" (listing >= 15 CA$).
// With 3 eBay sales or more in 30 days (e.v.sales): the eBay reference decides, level "ok" (or "trop beau").
// Version à confirmer (e.v.doubt: hedged or contradictory title; e.v = the cheapest plausible version): at most
// « à vérifier », on that cheapest version's reference.
export function levels(e, st, settings, coefs, pct, min) {
  const L = levels0(e, st, settings, coefs, pct, min);
  if (!L || !e.v.doubt || !L.lvl) return L;
  return { ...L, lvl: 'check', src: `${L.src} · version à confirmer (réf. de la version la moins chère)` };
}
function levels0(e, st, settings, coefs, pct, min) {
  const rate = settings.rate ?? 1.4, usd = e.v.usd;
  const gap = settings.checkGap ?? 10, floor = settings.checkMin ?? 15;
  const eb = ebayRef(e.v.sales, e.k, coefs);
  if (eb) {
    const old = usd == null ? null : judgeAt(e, usd * rate, coefs, pct), oldOk = !!old && old.deal && old.ref >= min;
    const a = judgeAt(e, eb.cad / (coefs[e.k ?? 'LP'] ?? 0.7), coefs, pct);
    if (a.deal && a.ref >= min) return { lvl: 'ok', a, src: eb.src, oldOk, old, ebay: eb };
    if (a.suspect && e.total >= floor) return { lvl: 'check', tooGood: true, a, src: eb.src, oldOk, old, ebay: eb };
    return { lvl: null, a, oldOk, old, ebay: eb, why: a.suspect ? `trop beau, mais annonce sous ${cad(floor)}` : `ventes eBay plus basses : réf. ${cad(a.ref)}` };
  }
  if (usd == null) {
    if (e.total >= floor) return { lvl: 'check', noRef: true, a: { diff: null, ref: null }, src: 'pas de prix de référence', oldOk: false };
    return null;
  }
  const old = judgeAt(e, usd * rate, coefs, pct), oldOk = old.deal && old.ref >= min;
  const x = e.v.k ? st[e.v.k] : null;
  const med = x ? x[0] / 100 : usd, lo = x && x[1] != null ? x[1] / 100 : null;
  const fragile = x ? !!x[2] : true; // unknown reliability: prudent
  if (!fragile) {
    const a = judgeAt(e, med * rate, coefs, pct);
    if (a.deal && a.ref >= min) return { lvl: 'ok', a, src: 'TCGplayer médiane 30 j', oldOk, old };
    if (a.suspect && e.total >= floor) return { lvl: 'check', tooGood: true, a, src: 'TCGplayer médiane 30 j', oldOk, old };
    return { lvl: null, a, oldOk, old, why: a.suspect ? `trop beau, mais annonce sous ${cad(floor)}` : `médiane 30 j TCGplayer plus basse : réf. ${cad(a.ref)}` };
  }
  // The cheapest TCGplayer listing is any condition (product-level price, no condition): no condition coefficient on it.
  const coef = coefs[e.k ?? 'LP'] ?? 0.7;
  const cands = [[usd * rate * coef, 'TCGplayer du jour'], [med * rate * coef, 'TCGplayer médiane 30 j'], ...(lo != null ? [[lo * rate, 'annonce TCGplayer la moins chère, tous états']] : [])];
  const [refCad, src0] = cands.reduce((m, c) => c[0] < m[0] ? c : m);
  const src = !x ? 'prix du jour, sans historique' : src0;
  const a = judgeAt(e, refCad / coef, coefs, pct);
  if (a.deal && a.ref - e.total >= gap && e.total >= floor) return { lvl: 'check', a, src, oldOk, old };
  if (a.suspect && e.total >= floor) return { lvl: 'check', tooGood: true, a, src, oldOk, old };
  const why = a.suspect ? `trop beau, mais annonce sous ${cad(floor)}`
    : !a.deal ? `marché mince : au-dessus de la réf. prudente ${cad(a.ref)} (${src})`
    : e.total < floor ? `marché mince : annonce sous ${cad(floor)} (minimum « à vérifier »)`
    : `marché mince : moins de ${cad(gap)} sous la réf. prudente ${cad(a.ref)}`;
  return { lvl: null, a, oldOk, old, why };
}

// Version used by an alert: the one written ({ v }), or for a « version à confirmer » ({ v: null, doubt, cands }) the
// cheapest plausible version with a price, marked doubt (levels() then stops at « à vérifier »), only when I miss one
// of the plausible versions. null = no alert.
export function alertVersion(r, versions) {
  if (r.v) return r.v.miss ? r.v : null;
  if (!r.doubt) return null;
  const c = versions.filter(x => (r.cands ?? []).includes(x.key));
  const priced = c.filter(x => x.usd != null).sort((a, b) => a.usd - b.usd);
  if (!c.some(x => x.miss) || !priced.length) return null;
  return { ...priced[0], miss: true, label: `${priced[0].label} ? (version à confirmer : ${r.doubt})`, doubt: r.doubt };
}
