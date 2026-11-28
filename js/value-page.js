// Page "Valeur": value of my collection over time (price history from data/history/, see tools/history.mjs).
// Two curves: my current collection at past prices, or my collection at each date (versions counted from the
// day they were checked). Real value (condition coefficients) by default, NM on demand. Hand-made SVG chart.
import { getState, getCardState } from './store.js';
import { versionsOf, versionValue } from './collection.js';
import { loadAllCards, listMembers, trackedPokemon } from './allcards.js';
import { getSetNames } from './api.js';
import { app, setHeader, esc, money, toDisplay } from './ui.js';

const histories = new Map();
export const loadHistory = id => {
  if (!histories.has(id)) histories.set(id, fetch(new URL(`../data/history/${id}.json`, import.meta.url))
    .then(r => r.ok ? r.json() : null).catch(() => null));
  return histories.get(id);
};

const DAY = 86400000;
const iso = t => new Date(t).toISOString().slice(0, 10);
const opts = { mode: 'real', curve: 'now', period: '6m', list: 'all' };

// Series key of a version in the history: standard finish of the card's product, or the version's product.
function seriesKey(card, v) {
  if (!v.custom) return card.tcg?.ref?.[v.key] ?? null;
  return v.tcg?.p && v.tcg?.sub ? `${v.tcg.p}|${v.tcg.sub}` : null;
}

// Owned versions of the chosen Pokémon (each card once), with their price history.
function ownedItems(byDex, ids, hist) {
  const out = [], seen = new Set();
  for (const id of ids) {
    const h = hist.get(id);
    for (const c of byDex[id] ?? []) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      const own = getCardState(c.id)?.variants ?? {};
      for (const v of versionsOf(c)) {
        const o = own[v.key];
        if (!o) continue;
        const k = seriesKey(c, v);
        out.push({ card: c, v, o, now: versionValue(c, v, o), series: k && h?.s?.[k] ? { dates: h.dates, prices: h.s[k] } : null });
      }
    }
  }
  return out;
}

// Price of a series at a date: last known price on or before it, else the first one after.
function priceAt(series, date) {
  let best = null;
  for (let i = 0; i < series.dates.length; i++) {
    if (series.prices[i] == null) continue;
    if (series.dates[i] <= date) best = series.prices[i];
    else { if (best == null) best = series.prices[i]; break; }
  }
  return best;
}

// Value of one version at a date (USD): the past price × condition, or today's value without history.
function itemValue(it, date, mode) {
  if (!it.now && !it.series) return 0;
  const today = date >= iso(Date.now());
  if (today || !it.series) return it.now ? it.now[mode] : 0;
  const p = priceAt(it.series, date);
  if (p == null) return it.now ? it.now[mode] : 0;
  if (mode === 'nm') return p;
  const graded = it.o.condition === 'GRADED' && it.o.gradedPrice != null;
  if (graded) return it.o.gradedPrice;
  return it.o.condition === 'GRADED' ? p : p * (getState().settings.conditionCoefficients[it.o.condition] ?? 1);
}

function totalAt(items, date, mode, curve) {
  const end = new Date(date + 'T23:59:59Z').getTime();
  let sum = 0;
  for (const it of items) if (curve === 'now' || (it.o.addedAt ?? 0) <= end) sum += itemValue(it, date, mode);
  return sum;
}

// Dates of the chart: period start, every history date inside, today.
function chartDates(items, period) {
  const all = new Set();
  for (const it of items) if (it.series) for (const d of it.series.dates) all.add(d);
  const sorted = [...all].sort(), today = iso(Date.now());
  const back = { '1m': 30, '6m': 182, '1y': 365 }[period];
  const start = back ? iso(Date.now() - back * DAY) : sorted[0] ?? today;
  return [...new Set([start, ...sorted.filter(d => d > start && d < today), today])];
}

// For the Lists page: { real, change30, pct30 } of the whole collection (current collection at past prices).
export async function valueSummary(byDex) {
  const ids = trackedPokemon(), hist = new Map(await Promise.all(ids.map(async id => [id, await loadHistory(id)])));
  const items = ownedItems(byDex, ids, hist);
  const now = totalAt(items, iso(Date.now()), 'real', 'now'), then = totalAt(items, iso(Date.now() - 30 * DAY), 'real', 'now');
  const hasHistory = items.some(it => it.series);
  return { real: now, change30: hasHistory ? now - then : null, pct30: hasHistory && then ? (now - then) / then * 100 : null };
}

export const changeText = (d, pct) => d == null ? '' : `<span class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '▲ +' : '▼ −'}${money(Math.abs(d))}${pct != null ? ` (${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)} %)` : ''}</span>`;

// ---------- Page ----------
let data = null, hist = new Map(), setNames = {}, token = 0, points = [];

export function renderValue() {
  const t = ++token;
  setHeader('Valeur', true);
  app.innerHTML = '<div id="va-head"><p class="empty">Chargement…</p></div><div id="va-controls"></div><div id="va-chart"></div><div id="va-movers"></div>';
  getSetNames().then(n => { setNames = n; }).catch(() => {});
  const ids = trackedPokemon();
  Promise.all(ids.map(async id => [id, await loadHistory(id)])).then(h => {
    hist = new Map(h);
    loadAllCards(d => { if (t !== token) return; data = d; draw(d.complete ? '' : `Chargement… ${d.done}/${d.total} Pokémon`); });
  });
  bind();
}

function draw(status = '') {
  const lists = getState().lists;
  const ids = opts.list === 'all' ? trackedPokemon() : listMembers(lists.find(l => l.id === opts.list) ?? { pokemon: [] });
  const items = ownedItems(data.byDex, ids, hist), mode = opts.mode;
  const dates = chartDates(items, opts.period);
  points = dates.map(d => ({ d, v: totalAt(items, d, mode, opts.curve) }));
  const today = iso(Date.now());
  const now = totalAt(items, today, mode, 'now'), m30 = totalAt(items, iso(Date.now() - 30 * DAY), mode, 'now');
  const noHist = items.filter(it => !it.series && it.now).length, unpriced = items.filter(it => !it.now).length;
  const anyHist = items.some(it => it.series);

  document.getElementById('va-head').innerHTML = `
    <div class="va-hero">
      <div class="muted small">${mode === 'real' ? 'Valeur réelle actuelle' : 'Valeur si tout NM'}</div>
      <div class="va-big">${money(now)}</div>
      <div class="small">${anyHist ? `30 jours : ${changeText(now - m30, m30 ? (now - m30) / m30 * 100 : null)}` : '<span class="muted">Historique pas encore disponible</span>'}</div>
    </div>
    ${status ? `<p class="muted small">${esc(status)}</p>` : ''}`;

  const seg = (name, value, options) => `<div class="seg wide-seg">${options.map(([v, l]) =>
    `<button data-${name}="${v}" class="${value === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  document.getElementById('va-controls').innerHTML = `
    <div class="filter-row">${seg('mode', opts.mode, [['real', 'Valeur réelle'], ['nm', 'Valeur NM']])}</div>
    <div class="filter-row">${seg('curve', opts.curve, [['now', 'Collection actuelle'], ['dated', 'À chaque date']])}</div>
    <p class="muted small va-explain">${opts.curve === 'now' ? 'Ma collection actuelle aux prix passés : montre l’évolution des prix.'
      : 'Ma collection à chaque date : chaque version compte à partir du jour où je l’ai cochée.'}</p>
    <div class="filter-row">${seg('period', opts.period, [['1m', '1 mois'], ['6m', '6 mois'], ['1y', '1 an'], ['all', 'Tout']])}</div>
    ${lists.length > 1 ? `<div class="filter-row"><select id="va-list"><option value="all">Toute la collection</option>
      ${lists.map(l => `<option value="${l.id}" ${opts.list === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>` : ''}`;

  drawChart();
  const notes = [noHist && `${noHist} version${noHist > 1 ? 's' : ''} sans historique TCGplayer, comptée${noHist > 1 ? 's' : ''} à leur prix actuel`,
    unpriced && `${unpriced} version${unpriced > 1 ? 's' : ''} sans prix`].filter(Boolean);
  document.getElementById('va-chart').insertAdjacentHTML('beforeend', notes.length ? `<p class="muted small">${notes.join(' · ')}.</p>` : '');
  drawMovers(items, dates[0]);
}

// ---- Chart: one line, crosshair + value on touch ----
function drawChart() {
  const box = document.getElementById('va-chart');
  const W = Math.max(280, box.clientWidth || app.clientWidth - 32), H = 210, L = 52, R = 10, T = 12, B = 26;
  if (points.length < 2) { box.innerHTML = '<p class="empty">Pas assez de points pour un graphique.</p>'; return; }
  const vals = points.map(p => toDisplay(p.v)), lo0 = Math.min(...vals), hi0 = Math.max(...vals);
  const pad = (hi0 - lo0) * 0.1 || hi0 * 0.05 || 1, lo = Math.max(0, lo0 - pad), hi = hi0 + pad;
  const t0 = Date.parse(points[0].d), t1 = Date.parse(points.at(-1).d);
  const x = d => L + (Date.parse(d) - t0) / (t1 - t0 || 1) * (W - L - R);
  const y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const ticks = [0, 1, 2, 3].map(i => lo + (hi - lo) * i / 3);
  const cur = getState().settings.currency === 'CAD' ? 'CA$' : 'US$';
  const fmtY = v => cur + (v >= 10000 ? (v / 1000).toFixed(1) + 'k' : Math.round(v));
  const fmtD = d => new Date(d + 'T12:00:00Z').toLocaleDateString('fr-CA', { day: 'numeric', month: 'short', year: '2-digit' });
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.d).toFixed(1)},${y(vals[i]).toFixed(1)}`).join('');
  const area = `${line}L${x(points.at(-1).d).toFixed(1)},${H - B}L${L},${H - B}Z`;
  box.innerHTML = `
    <div class="va-tip" id="va-tip"></div>
    <svg class="va-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Évolution de la valeur">
      ${ticks.map(v => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${fmtY(v)}</text>`).join('')}
      <text class="ax" x="${L}" y="${H - 6}">${fmtD(points[0].d)}</text>
      <text class="ax" x="${W - R}" y="${H - 6}" text-anchor="end">${fmtD(points.at(-1).d)}</text>
      <path class="area" d="${area}"/><path class="line" d="${line}"/>
      <line class="cross" id="va-cross" y1="${T}" y2="${H - B}" visibility="hidden"/>
      <circle class="dot" id="va-dot" r="5" visibility="hidden"/>
      <rect x="0" y="0" width="${W}" height="${H}" fill="transparent" id="va-hit"/>
    </svg>`;
  const svg = box.querySelector('svg'), tip = box.querySelector('#va-tip');
  const show = e => {
    const r = svg.getBoundingClientRect(), px = (e.clientX - r.left) * W / r.width;
    let i = 0; for (let k = 1; k < points.length; k++) if (Math.abs(x(points[k].d) - px) < Math.abs(x(points[i].d) - px)) i = k;
    const cx = x(points[i].d), cy = y(vals[i]);
    for (const el of [svg.querySelector('#va-cross'), svg.querySelector('#va-dot')]) el.setAttribute('visibility', 'visible');
    svg.querySelector('#va-cross').setAttribute('x1', cx); svg.querySelector('#va-cross').setAttribute('x2', cx);
    svg.querySelector('#va-dot').setAttribute('cx', cx); svg.querySelector('#va-dot').setAttribute('cy', cy);
    tip.innerHTML = `<b>${money(points[i].v)}</b> <span class="muted">${fmtD(points[i].d)}</span>`;
    tip.style.visibility = 'visible';
  };
  const hide = () => { tip.style.visibility = 'hidden'; svg.querySelector('#va-cross').setAttribute('visibility', 'hidden'); svg.querySelector('#va-dot').setAttribute('visibility', 'hidden'); };
  svg.onpointerdown = svg.onpointermove = show;
  svg.onpointerleave = hide;
}

// ---- Top 5 up / down over the period (versions with a price history) ----
function drawMovers(items, start) {
  const mode = opts.mode, today = iso(Date.now());
  const moves = items.filter(it => it.series && it.now).map(it => {
    const a = itemValue(it, start, mode), b = itemValue(it, today, mode);
    return { it, a, b, d: b - a, pct: a ? (b - a) / a * 100 : null };
  }).filter(m => Math.abs(m.d) >= 0.01);
  const up = moves.filter(m => m.d > 0).sort((p, q) => q.d - p.d).slice(0, 5);
  const down = moves.filter(m => m.d < 0).sort((p, q) => p.d - q.d).slice(0, 5);
  const row = m => `<button class="va-move" data-card="${esc(m.it.card.id)}">
    <span class="va-move-name">${esc(m.it.card.name)} <span class="muted small">${esc(setNames[m.it.card.setId] ?? m.it.card.setName ?? m.it.card.setId)} #${esc(m.it.card.localId)} · ${esc(m.it.v.label)}</span></span>
    <span class="va-move-val">${money(m.a)} → ${money(m.b)}<br>${changeText(m.d, m.pct)}</span></button>`;
  document.getElementById('va-movers').innerHTML = !moves.length ? '' : `
    <h3>Ont le plus monté</h3>${up.length ? up.map(row).join('') : '<p class="muted small">Aucune hausse sur la période.</p>'}
    <h3>Ont le plus baissé</h3>${down.length ? down.map(row).join('') : '<p class="muted small">Aucune baisse sur la période.</p>'}`;
}

function bind() {
  app.onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.card) {
      const { openCardSheet } = await import('./pokemon-page.js');
      const card = Object.values(data.byDex).flat().find(c => c.id === b.dataset.card);
      if (card) openCardSheet(card, () => draw());
      return;
    }
    for (const k of ['mode', 'curve', 'period']) if (b.dataset[k]) { opts[k] = b.dataset[k]; draw(); return; }
  };
  app.onchange = e => { if (e.target.id === 'va-list') { opts.list = e.target.value; draw(); } };
}
