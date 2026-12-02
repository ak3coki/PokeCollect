// Manquantes tab: every missing card/version of my lists, grouped by Pokémon. Works offline
// (saved copy of the cards + local collection), for shops and conventions.
import { getState, updateSettings, isOwned } from './store.js';
import { visibleVersions, tierOfVersion, priceUSD } from './collection.js';
import { loadAllCards, genOf } from './allcards.js';
import { getPokemon } from './data.js';
import { getSetNames, imageUrls } from './api.js';
import { app, setHeader, esc, money, toDisplay, cardImg, artwork } from './ui.js';
import { openCardSheet } from './pokemon-page.js';
import { searchNumber, groupedQueries, ebayUrl } from './links.js';

const filters = { tier: 'all', maxPrice: null, gen: 0 };
let data = null, setNames = {}, items = [], token = 0;

const opt = (k, d) => getState().settings[k] ?? d;
const pokeName = id => getPokemon(id)?.name ?? '#' + id;
const setOf = c => setNames[c.setId] ?? c.setName ?? c.setId;

export function renderMissing() {
  const t = ++token;
  setHeader('Manquantes', false);
  app.innerHTML = '<div id="mi-top"></div><div id="mi-body"><p class="empty">Chargement des cartes…</p></div>';
  getSetNames().then(n => { setNames = n; if (t === token && data) drawBody(); }).catch(() => {});
  loadAllCards(d => {
    if (t !== token) return;
    data = d;
    if (!document.getElementById('mi-gen')) drawTop();
    drawBody(d.complete ? '' : `Chargement… ${d.done}/${d.total} Pokémon`);
  });
  bind();
}

function drawTop() {
  const gens = [...new Set(data.ids.map(genOf))];
  const { currency } = getState().settings;
  const seg = (name, value, options) => `<div class="seg wide-seg">${options.map(([v, l]) =>
    `<button data-${name}="${v}" class="${String(value) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  document.getElementById('mi-top').innerHTML = `
    <div class="filter-row">${seg('view', opt('missingView', 'icons'), [['icons', 'Icônes'], ['list', 'Liste']])}</div>
    <div class="filter-row">${seg('sort', opt('missingSort', 'pokemon'), [['pokemon', 'Pokémon'], ['price', 'Prix ↑'], ['set', 'Set']])}</div>
    <div class="filter-row">${seg('tier', filters.tier, [['all', 'Tout'], ['core', 'Cœur'], ['rare', 'Rare']])}</div>
    <div class="filter-row">
      <label class="price-max">Prix max
        <input id="mi-max" type="number" inputmode="decimal" min="0" step="1" placeholder="${currency}" value="${filters.maxPrice ?? ''}">
      </label>
      <select id="mi-gen">
        <option value="0">Toutes les générations</option>
        ${gens.map(g => `<option value="${g}" ${filters.gen === g ? 'selected' : ''}>Gen ${g}</option>`).join('')}
      </select>
    </div>`;
}

// Missing versions (each card once, under the first Pokémon of my lists that has it).
function collect() {
  const out = [], seen = new Set();
  for (const dex of data.ids) {
    if (filters.gen && genOf(dex) !== filters.gen) continue;
    for (const card of data.byDex[dex] ?? []) {
      for (const v of visibleVersions(card)) {
        const key = card.id + '|' + v.key;
        if (seen.has(key) || isOwned(card.id, v.key)) continue;
        seen.add(key);
        if (filters.tier !== 'all' && tierOfVersion(card, v) !== filters.tier) continue;
        const price = priceUSD(card, v);
        if (filters.maxPrice != null && price != null && toDisplay(price) > filters.maxPrice) continue;
        out.push({ dex, card, v, price });
      }
    }
  }
  return out;
}

function drawBody(status = '') {
  const body = document.getElementById('mi-body');
  if (!body) return;
  items = collect();
  const sort = opt('missingSort', 'pokemon');
  const offline = !navigator.onLine ? '<p class="muted small">Hors ligne : copie enregistrée sur l’appareil.</p>' : '';
  const info = (status ? `<p class="muted small">${esc(status)}</p>` : '') + offline;
  if (!items.length) { body.innerHTML = info + '<p class="empty">Rien ne manque avec ces filtres 🎉</p>'; return; }
  const total = items.reduce((s, x) => s + (x.price ?? 0), 0), unpriced = items.filter(x => x.price == null).length;
  const summary = `<p class="muted small">${items.length} manquantes · ≈ ${money(total)}${unpriced ? ` + ${unpriced} sans prix` : ''}</p>
    ${navigator.onLine ? '<button class="btn-small" id="mi-offline">Préparer pour hors ligne (images)</button>' : ''}`;
  if (sort === 'pokemon') {
    const groups = new Map();
    for (const x of items) (groups.get(x.dex) ?? groups.set(x.dex, []).get(x.dex)).push(x);
    body.innerHTML = info + summary + [...groups].map(([dex, list]) => {
      const sum = list.reduce((s, x) => s + (x.price ?? 0), 0);
      return `<section class="mi-group">
        <h2 class="col-group-head"><img src="${artwork(dex)}" alt="" loading="lazy">${esc(pokeName(dex))}
          <span class="muted small">${list.length} manquante${list.length > 1 ? 's' : ''}, ≈ ${money(sum)}</span></h2>
        ${ebayButtons(dex, list)}
        ${render(list, false)}</section>`;
    }).join('');
  } else {
    const sorted = [...items].sort(sort === 'price'
      ? (a, b) => (a.price ?? Infinity) - (b.price ?? Infinity)
      : (a, b) => setOf(a.card).localeCompare(setOf(b.card)) || (parseInt(a.card.localId, 10) || 0) - (parseInt(b.card.localId, 10) || 0));
    body.innerHTML = info + summary + render(sorted, true);
  }
}

// eBay Canada searches for the numbers shown (filters applied): "eBay Canada" + "Vendus", or "eBay 1/2"…
export function ebayButtons(dex, list) {
  const qs = groupedQueries(pokeName(dex), list.map(x => searchNumber(x.card)));
  const label = (w, i) => qs.length > 1 ? `${w} ${i + 1}/${qs.length}` : w;
  const a = (q, i, sold) => `<a class="buy-link" href="${esc(ebayUrl(q, sold))}" target="_blank" rel="noopener">${label(sold ? 'Vendus' : qs.length > 1 ? 'eBay' : 'eBay Canada', i)}</a>`;
  return `<div class="buy-links mi-ebay">${qs.map((q, i) => a(q, i, false)).join('')}${qs.map((q, i) => a(q, i, true)).join('')}</div>`;
}

function render(list, withPokemon) {
  if (opt('missingView', 'icons') === 'list') {
    return `<div class="mi-list">${list.map(x => `
      <button class="mi-row" data-i="${items.indexOf(x)}">
        <span class="mi-name">${esc(x.card.name)}${withPokemon && !x.card.name.includes(pokeName(x.dex)) ? ` <small class="muted">(${esc(pokeName(x.dex))})</small>` : ''}</span>
        <span class="mi-set muted">${esc(setOf(x.card))} · #${esc(x.card.localId)}</span>
        <span class="mi-v">${esc(x.v.label)}</span>
        <span class="mi-price">${x.price != null ? money(x.price) : '—'}</span>
      </button>`).join('')}</div>`;
  }
  return `<div class="card-grid">${list.map(x => `
    <button class="mi-tile" data-i="${items.indexOf(x)}">
      <div class="card-frame">${cardImg(x.card)}</div>
      <div class="mi-tile-v">${esc(x.v.label)}</div>
      <div class="card-caption">#${esc(x.card.localId)} <span class="card-price">${x.price != null ? money(x.price) : ''}</span></div>
    </button>`).join('')}</div>`;
}

// Loads the pictures of every missing card once, so the offline copy shows them (kept by the service worker).
async function prepareOffline(btn) {
  const urls = [...new Set(items.map(x => imageUrls(x.card, 'low')[0]).filter(Boolean))];
  let done = 0;
  btn.disabled = true;
  const queue = [...urls];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let u; (u = queue.shift());) {
      await new Promise(res => { const i = new Image(); i.onload = i.onerror = res; i.src = u; });
      btn.textContent = `Images… ${++done}/${urls.length}`;
    }
  }));
  btn.textContent = `✓ ${urls.length} images prêtes hors ligne`;
}

function bind() {
  app.onclick = e => {
    if (e.target.id === 'mi-offline') { prepareOffline(e.target); return; }
    const it = e.target.closest('[data-i]');
    if (it) { openCardSheet(items[Number(it.dataset.i)].card, () => drawBody()); return; }
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.view) updateSettings({ missingView: b.dataset.view });
    else if (b.dataset.sort) updateSettings({ missingSort: b.dataset.sort });
    else if (b.dataset.tier) filters.tier = b.dataset.tier;
    else return;
    drawTop(); drawBody();
  };
  app.oninput = e => {
    if (e.target.id !== 'mi-max') return;
    const v = parseFloat(e.target.value);
    filters.maxPrice = Number.isFinite(v) ? v : null;
    drawBody();
  };
  app.onchange = e => {
    if (e.target.id === 'mi-gen') { filters.gen = Number(e.target.value); drawBody(); }
  };
}
