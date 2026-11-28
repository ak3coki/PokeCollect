// Revue rapide des états: my owned versions, most expensive first, one row each with NM / LP / MP / HP / DMG / Gradée
// buttons to tag the condition fast. No condition = NM.
import { getState, getCardState, setCondition } from './store.js';
import { versionsOf, valueStats, versionValue, priceUSD } from './collection.js';
import { loadAllCards } from './allcards.js';
import { getSetNames } from './api.js';
import { app, setHeader, esc, money, cardImg } from './ui.js';
import { CONDITIONS, gradedFields, onGradedChange, valueLine, openCardSheet } from './pokemon-page.js';

let rows = [], cards = [], setNames = {}, token = 0, onlyNM = false;

const rate = () => { const s = getState().settings; return s.currency === 'CAD' ? s.usdToCad : 1; };

export function renderReview() {
  const t = ++token;
  setHeader('Revue des états', true);
  app.innerHTML = '<div id="rv-top"></div><div id="rv-body"><p class="empty">Chargement des cartes…</p></div>';
  getSetNames().then(n => { setNames = n; }).catch(() => {});
  loadAllCards(d => {
    if (t !== token) return;
    const seen = new Set();
    cards = d.ids.flatMap(id => d.byDex[id] ?? []).filter(c => !seen.has(c.id) && seen.add(c.id));
    collect();
    draw(d.complete ? '' : `Chargement… ${d.done}/${d.total} Pokémon`);
  });
  bind();
}

// Owned versions, by NM price (highest first, no price last). The order is kept while tagging.
function collect() {
  rows = [];
  for (const c of cards) {
    const own = getCardState(c.id)?.variants ?? {};
    for (const v of versionsOf(c)) if (own[v.key]) rows.push({ card: c, v, price: priceUSD(c, v) });
  }
  rows.sort((a, b) => (b.price ?? -1) - (a.price ?? -1));
}

function draw(status = '') {
  document.getElementById('rv-top').innerHTML = `
    <div id="rv-value">${valueLine(valueStats(cards))}</div>
    <p class="muted small">${status ? esc(status) + ' · ' : ''}${rows.length} versions possédées, de la plus chère à la moins chère. Sans état = NM.</p>
    <label class="switch-row"><span>Seulement celles encore en NM</span><input type="checkbox" id="rv-nm" ${onlyNM ? 'checked' : ''}></label>`;
  const list = rows.map((r, i) => [r, i]).filter(([r]) => !onlyNM || (cond(r) === 'NM'));
  document.getElementById('rv-body').innerHTML = list.length
    ? `<div class="rv-list">${list.map(([r, i]) => rowHtml(r, i)).join('')}</div>`
    : '<p class="empty">Rien à afficher.</p>';
}

const cond = r => getCardState(r.card.id)?.variants?.[r.v.key]?.condition ?? 'NM';

function rowHtml(r, i) {
  const o = getCardState(r.card.id)?.variants?.[r.v.key];
  if (!o) return '';
  const c = o.condition ?? 'NM', val = versionValue(r.card, r.v, o);
  return `<div class="rv-row" data-i="${i}">
    <button class="rv-img" data-open="${i}">${cardImg(r.card)}</button>
    <div class="rv-info">
      <div class="rv-name">${esc(r.card.name)} <span class="muted small">${esc(setNames[r.card.setId] ?? r.card.setName ?? r.card.setId)} · #${esc(r.card.localId)}</span></div>
      <div class="muted small">${esc(r.v.label)} · ${val ? `NM ${money(val.nm)}${c !== 'NM' ? ` → <b>${money(val.real)}</b>` : ''}` : 'sans prix'}</div>
      <div class="rv-conds">${CONDITIONS.map(k => `<button data-set="${k}" class="${c === k ? 'on' : ''}">${k === 'GRADED' ? 'Gradée' : k === 'DMG' ? 'DMG' : k}</button>`).join('')}</div>
      ${c === 'GRADED' ? gradedFields(r.card, r.v.key, o, rate()) : ''}
    </div>
  </div>`;
}

// Redraws one row and the totals (keeps the scroll position).
function refresh(i) {
  const el = app.querySelector(`.rv-row[data-i="${i}"]`);
  if (el) el.outerHTML = rowHtml(rows[i], i);
  document.getElementById('rv-value').innerHTML = valueLine(valueStats(cards));
}

function bind() {
  app.onclick = e => {
    const b = e.target.closest('button');
    const row = e.target.closest('.rv-row');
    if (!b || !row) return;
    const i = Number(row.dataset.i), r = rows[i];
    if (b.dataset.open) { openCardSheet(r.card, () => refresh(i)); return; }
    if (b.dataset.set) {
      const o = getCardState(r.card.id).variants[r.v.key];
      setCondition(r.card.id, r.v.key, b.dataset.set, o.grade);
      refresh(i);
    }
  };
  app.onchange = e => {
    if (e.target.id === 'rv-nm') { onlyNM = e.target.checked; draw(); return; }
    const row = e.target.closest('.rv-row');
    if (row && onGradedChange(rows[Number(row.dataset.i)].card.id, e.target, rate())) refresh(Number(row.dataset.i));
  };
}
