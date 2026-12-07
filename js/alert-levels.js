// Alert levels, shared by the Worker (worker/src/index.js) and tools/alert-sim.mjs.
import { assess } from './listing-match.js';

const cad = v => 'CA$' + (v < 100 ? v.toFixed(2) : Math.round(v));
const judgeAt = (e, tcg, coefs, pct) => assess({ total: e.total, tcg, cond: e.k, coefs, dealPct: pct,
  auction: false, graded: false, versionKnown: true, maxCAD: null });

// Two alert levels:
//   "ok"    solid reference (TCGplayer price not fragile): 30-day median x condition, usual thresholds.
//   "check" fragile reference (thin market): prudent reference = lowest of today's market, 30-day median and the
//           cheapest TCGplayer listing, x condition; only the % threshold. Low-priority notification "⚠️ marché mince".
// "old" = the former rule (today's market price x condition), to log the alerts that no longer go out.
// "check" also needs, by default, 10 CA$ under the reference and a listing of 15 CA$ or more (Réglages > Alertes).
// "Too good" (80 % or more under the reference): never blocked, sent as "check" with "⚠️ trop beau" (listing >= 15 CA$).
// No price at all for the version (no TCGplayer product): "check" with "pas de prix de référence" (listing >= 15 CA$).
export function levels(e, st, settings, coefs, pct, min) {
  const rate = settings.rate ?? 1.4, usd = e.v.usd;
  const gap = settings.checkGap ?? 10, floor = settings.checkMin ?? 15;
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
