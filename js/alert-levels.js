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
export function levels(e, st, settings, coefs, pct, min) {
  const rate = settings.rate ?? 1.4, usd = e.v.usd;
  if (usd == null) return null;
  const old = judgeAt(e, usd * rate, coefs, pct), oldOk = old.deal && old.ref >= min;
  const x = e.v.k ? st[e.v.k] : null;
  const med = x ? x[0] / 100 : usd, lo = x && x[1] != null ? x[1] / 100 : null;
  const fragile = x ? !!x[2] : true; // unknown reliability: prudent
  if (!fragile) {
    const a = judgeAt(e, med * rate, coefs, pct);
    if (a.deal && a.ref >= min) return { lvl: 'ok', a, src: x ? 'TCGplayer médiane 30 j' : 'TCGplayer', oldOk, old };
    return { lvl: null, a, oldOk, old, why: a.suspect ? 'trop bas pour être vrai (−80 % ou plus)' : `médiane 30 j TCGplayer plus basse : réf. ${cad(a.ref)}` };
  }
  const p = Math.min(usd, med, lo ?? Infinity);
  const src = p === lo ? 'annonce TCGplayer la moins chère' : p === med && x ? 'TCGplayer médiane 30 j' : 'TCGplayer du jour';
  const a = judgeAt(e, p * rate, coefs, pct);
  if (a.deal) return { lvl: 'check', a, src, oldOk, old };
  return { lvl: null, a, oldOk, old, why: a.suspect ? 'trop bas pour être vrai (−80 % ou plus)' : `marché mince : au-dessus de la réf. prudente ${cad(a.ref)} (${src})` };
}
