// eBay sales typed by hand on the card sheet ("Ajouter des ventes"): stored with the collection (local + encrypted
// backup), they count in the eBay reference like the auctions caught by the Worker (js/reference.js).
import { getCardState, getState } from './store.js';
import { addSalesSource, salesOf } from './reference.js';
import { esc } from './ui.js';
import { ebayUrl, ebayQuery } from './links.js';

addSalesSource((cardId, key) => (getCardState(cardId)?.sales?.[key] ?? [])
  .map(x => ({ p: x.p + (x.s ?? 0), k: x.k, d: x.d, m: 1, t: x.t })));

const CONDS = ['NM', 'LP', 'MP', 'HP', 'DMG'];
const cad = v => 'CA$' + (v < 100 ? v.toFixed(2) : Math.round(v));
const today = () => new Date().toLocaleDateString('en-CA');
const DAY = 864e5;

export const salesCount = (card, v) => salesOf(card.id, v.key).length;

// Small chart: each sale as a dot (hollow = typed by hand), weekly median as a line; prices brought back to NM.
function chart(sales) {
  const coefs = getState().settings.conditionCoefficients, nm = s => s.p / (coefs[s.k ?? 'LP'] ?? 0.7);
  const end = Date.now(), start = end - 12 * 7 * DAY;
  const pts = sales.map(s => ({ x: Date.parse(s.d + 'T12:00:00Z'), y: nm(s), m: s.m })).filter(p => p.x >= start);
  if (!pts.length) return '';
  const weeks = [];
  for (let w = 0; w < 12; w++) {
    const a = start + w * 7 * DAY, ys = pts.filter(p => p.x >= a && p.x < a + 7 * DAY).map(p => p.y).sort((x, y) => x - y);
    if (ys.length) weeks.push({ x: a + 3.5 * DAY, y: ys.length % 2 ? ys[ys.length >> 1] : (ys[ys.length / 2 - 1] + ys[ys.length / 2]) / 2 });
  }
  const ys = pts.map(p => p.y), lo = Math.min(...ys), hi = Math.max(...ys), W = 300, H = 70;
  const X = x => ((x - start) / (end - start) * (W - 12) + 6).toFixed(1);
  const Y = y => (H - 8 - (hi === lo ? 0.5 : (y - lo) / (hi - lo)) * (H - 16)).toFixed(1);
  return `<svg class="sales-chart" viewBox="0 0 ${W} ${H}" aria-hidden="true">
    ${weeks.length > 1 ? `<polyline points="${weeks.map(w => `${X(w.x)},${Y(w.y)}`).join(' ')}"/>` : ''}
    ${pts.map(p => `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="4" class="${p.m ? 'manual' : ''}"/>`).join('')}
  </svg><div class="muted small">12 dernières semaines, prix ramenés en NM · ${cad(lo)} – ${cad(hi)} · ● captée ○ saisie</div>`;
}

const row = (k = 'LP') => `<div class="sale-row">
  <input type="number" inputmode="decimal" min="0" step="0.01" placeholder="Prix CA$" data-f="p">
  <input type="number" inputmode="decimal" min="0" step="0.01" placeholder="Port" data-f="s">
  <select data-f="k">${CONDS.map(c => `<option ${c === k ? 'selected' : ''}>${c}</option>`).join('')}</select>
  <input type="date" value="${today()}" max="${today()}" data-f="d">
</div>`;

// Panel under a version of the card sheet.
export function salesPanel(card, v) {
  const typed = (getCardState(card.id)?.sales?.[v.key] ?? []).slice().sort((a, b) => b.d.localeCompare(a.d));
  const all = salesOf(card.id, v.key), since = new Date(Date.now() - 30 * DAY).toLocaleDateString('en-CA');
  const n30 = all.filter(s => s.d >= since).length, m30 = all.filter(s => s.d >= since && s.m).length;
  return `<div class="sales-panel" data-sales="${esc(v.key)}">
    <div class="sales-head"><span class="small">${n30} vente${n30 > 1 ? 's' : ''} eBay sur 30 jours${m30 ? ` (dont ${m30} saisie${m30 > 1 ? 's' : ''})` : ''}${n30 < 3 ? ' · 3 nécessaires pour la référence eBay' : ''}</span>
      <a class="btn-small" href="${esc(ebayUrl(ebayQuery(card, v), true))}" target="_blank" rel="noopener">eBay vendus ↗</a></div>
    ${chart(all)}
    <div class="sale-rows">${row()}${row()}${row()}</div>
    <div class="btn-row"><button class="btn-small" data-sale-more>+ Ligne</button><button class="btn-small btn-primary" data-sale-add>Enregistrer</button></div>
    <p class="muted small">Prix et port en CA$, tels que vendus. Les lignes sans prix sont ignorées.</p>
    ${typed.length ? `<div class="sale-list">${typed.map(x => `<div class="sale-item"><span>${esc(x.d)} · ${esc(x.k)} · <b>${cad(x.p + (x.s ?? 0))}</b>${x.s ? ` <span class="muted">(dont port ${cad(x.s)})</span>` : ''}</span>
      <button class="icon-mini" data-sale-del="${x.t}" aria-label="Supprimer cette vente">🗑</button></div>`).join('')}</div>` : ''}
  </div>`;
}

// Rows of a panel -> sales to store.
export function readRows(panel) {
  const out = [], t0 = Date.now();
  panel.querySelectorAll('.sale-row').forEach((r, i) => {
    const f = n => r.querySelector(`[data-f="${n}"]`).value;
    const p = parseFloat(f('p').replace(',', '.')), s = parseFloat(f('s').replace(',', '.'));
    if (!(p > 0)) return;
    out.push({ p: Math.round(p * 100) / 100, s: s > 0 ? Math.round(s * 100) / 100 : 0, k: f('k'), d: f('d') || today(), t: t0 + i });
  });
  return out;
}
export const extraRow = panel => {
  const rows = panel.querySelector('.sale-rows'), last = [...rows.querySelectorAll('[data-f="k"]')].pop()?.value;
  rows.insertAdjacentHTML('beforeend', row(last));
};
