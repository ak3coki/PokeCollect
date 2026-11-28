// Pokémon page: one tile per card, version pips to check, tap on the image = detail sheet.
import { getPokemon, ERAS } from './data.js';
import { getCard, getSetNames, variantPrice, tcgplayerPrice } from './api.js';
import { getEntries, versionsOf, visibleVersions, progress, isFamilyHidden } from './collection.js';
import {
  getState, getCardState, isOwned, isHidden, isVariantHidden, toggleVariant, setVariant, setCondition,
  setHidden, setVariantHidden, addCustomVersion, removeCustomVersion, updateSettings,
} from './store.js';
import { app, setHeader, esc, money, toDisplay, cardImg } from './ui.js';

const details = new Map(); // cardId -> TCGdex card detail (prices), loaded on demand
const CONDITIONS = ['NM', 'LP', 'MP', 'HP', 'GRADED'];

// Filters stay the same while browsing between Pokémon.
const filters = { status: 'all', eras: new Set(), maxPrice: null };

let cards = [], setNames = {}, showHidden = false, observer = null, pageToken = 0;

export async function renderPokemon(dexId) {
  const token = ++pageToken;
  setHeader(getPokemon(dexId)?.name ?? '?', true);
  app.innerHTML = '<p class="empty">Chargement des cartes…</p>';
  showHidden = false;
  try {
    const onUpgrade = upgraded => { if (token === pageToken) { cards = upgraded; drawGrid(); } };
    [cards, setNames] = await Promise.all([getEntries(dexId, onUpgrade), getSetNames().catch(() => ({}))]);
  } catch {
    app.innerHTML = '<p class="empty">Impossible de charger les cartes. Vérifie ta connexion.</p>';
    return;
  }
  if (token !== pageToken) return;
  app.innerHTML = '<div class="progress-head" id="progress"></div><div id="filters"></div><div id="grid-wrap"></div>';
  drawFilters();
  drawGrid();
  bindGrid();
}

// ---------- Prices ----------
// USD price of one version, or undefined if not loaded yet, or null if none.
function priceOf(card, key) {
  const d = details.get(card.id);
  if (!d) return undefined;
  const p = variantPrice(d, key);
  if (p != null) return p;
  return card.baseVersions.length === 1 && card.baseVersions[0] === key ? tcgplayerPrice(d) : null;
}

// ---------- Filters ----------
function drawFilters() {
  const { currency } = getState().settings;
  const eras = ERAS.filter(e => cards.some(c => c.era === e));
  const missing = cards.filter(c => !details.has(c.id)).length;
  document.getElementById('filters').innerHTML = `
    <div class="filter-row">
      <div class="seg" data-group="status">
        ${[['all', 'Toutes'], ['owned', 'Possédées'], ['missing', 'Manquantes']].map(([v, l]) =>
          `<button data-status="${v}" class="${filters.status === v ? 'on' : ''}">${l}</button>`).join('')}
      </div>
      <div class="seg small-seg">
        ${['CAD', 'USD'].map(c => `<button data-currency="${c}" class="${currency === c ? 'on' : ''}">${c}</button>`).join('')}
      </div>
    </div>
    <div class="chips">
      ${eras.map(e => `<button data-era="${e}" class="chip ${filters.eras.has(e) ? 'on' : ''}">${e}</button>`).join('')}
    </div>
    <div class="filter-row">
      <label class="price-max">Prix max
        <input id="max-price" type="number" inputmode="decimal" min="0" step="1" placeholder="${currency}"
          value="${filters.maxPrice ?? ''}">
      </label>
      ${missing ? `<button class="btn-small" id="load-prices">Charger tous les prix (${missing})</button>`
        : '<span class="muted small">Tous les prix sont chargés</span>'}
    </div>`;
}

// ---------- Grid ----------
// One tile per card. Pips under the card = its versions (tap = owned or not). Tap on the image = detail sheet.
const PIP = { normal: 'N', reverse: 'R', holo: 'H', firstEdition: '1st', wPromo: 'W' };
const pipLabel = v => v.custom ? (v.label.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? '★') : (PIP[v.key] ?? '?');

// Lowest known USD price among versions; undefined = not loaded yet.
function cardPrice(c, vs) {
  const ps = vs.filter(v => !v.custom).map(v => priceOf(c, v.key));
  if (ps.some(p => p === undefined)) return undefined;
  const known = ps.filter(p => p != null);
  return known.length ? Math.min(...known) : null;
}

function cardStatus(c, vs) {
  const n = vs.filter(v => isOwned(c.id, v.key)).length;
  return { n, total: vs.length };
}

function passesFilters(c, vs) {
  const { n, total } = cardStatus(c, vs);
  const byVersion = getState().settings.progressMode === 'version';
  const owned = byVersion ? n === total : n > 0;
  if (filters.status === 'owned' && !owned) return false;
  if (filters.status === 'missing' && owned) return false;
  if (filters.eras.size && !filters.eras.has(c.era)) return false;
  if (filters.maxPrice != null) {
    const p = cardPrice(c, vs);
    if (p != null && toDisplay(p) > filters.maxPrice) return false; // unknown price stays visible
  }
  return true;
}

function drawGrid() {
  const visible = [], hidden = [];
  for (const c of cards) {
    const vs = visibleVersions(c);
    vs.length ? visible.push([c, vs]) : hidden.push(c);
  }
  const shown = visible.filter(([c, vs]) => passesFilters(c, vs));
  const unknown = filters.maxPrice != null ? shown.filter(([c, vs]) => cardPrice(c, vs) === undefined).length : 0;
  const s = shown.length > 1 ? 's' : '';

  document.getElementById('grid-wrap').innerHTML = `
    <p class="muted small grid-info">${shown.length} carte${s} affichée${s}
      ${unknown ? ` · ${unknown} sans prix chargé` : ''}</p>
    ${shown.length ? `<div class="card-grid">${shown.map(([c, vs]) => tile(c, vs)).join('')}</div>`
      : '<p class="empty">Aucune carte avec ces filtres.</p>'}
    ${hidden.length ? `
      <button class="btn-small toggle-hidden" id="toggle-hidden">
        ${showHidden ? 'Cacher' : 'Voir'} les cartes masquées (${hidden.length})</button>
      ${showHidden ? `<div class="card-grid hidden-grid">${hidden.map(c => tile(c, [])).join('')}</div>` : ''}` : ''}`;
  drawProgress();
  observePrices();
}

function countBadge(n, total) {
  return n > 0 && n < total ? `${n}/${total}` : '';
}

function tile(c, vs) {
  const p = cardPrice(c, vs);
  const { n, total } = cardStatus(c, vs);
  return `
    <div class="card-tile ${n ? 'owned' : ''}" data-id="${esc(c.id)}">
      <button class="card-open" data-open aria-label="Détails">
        <div class="card-frame">${cardImg(c)}<span class="count-badge">${countBadge(n, total)}</span></div>
      </button>
      <div class="card-meta">
        <div class="card-set">${esc(setNames[c.setId] ?? c.setId)}</div>
        <div class="card-sub">#${esc(c.localId)} · ${c.year || '?'}</div>
        <div class="card-price">${p ? money(p) : ''}</div>
      </div>
      ${vs.length ? `<div class="pips">${vs.map(v => `
        <button class="pip ${v.custom ? 'custom' : ''} ${isOwned(c.id, v.key) ? 'on' : ''}" data-v="${esc(v.key)}"
          aria-label="${esc(v.label)}" title="${esc(v.label)}">${esc(pipLabel(v))}</button>`).join('')}</div>` : ''}
    </div>`;
}

function drawProgress() {
  const { owned, total, pct } = progress(cards);
  const mode = getState().settings.progressMode === 'version' ? 'versions' : 'cartes';
  document.getElementById('progress').innerHTML = `
    <div class="progress-text"><b>${owned}</b> / ${total} ${mode} <span class="muted">· ${pct}%</span></div>
    <div class="bar"><div style="width:${pct}%"></div></div>`;
}

const replay = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };

function bindGrid() {
  app.oncontextmenu = e => { if (e.target.closest('.card-tile')) e.preventDefault(); };

  app.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    const t = b.closest('.card-tile');
    if (t && b.classList.contains('pip')) { tapPip(t, b); return; }
    if (t && 'open' in b.dataset) { openDetail(t.dataset.id); return; }
    if (b.dataset.status) { filters.status = b.dataset.status; }
    else if (b.dataset.era) { filters.eras.has(b.dataset.era) ? filters.eras.delete(b.dataset.era) : filters.eras.add(b.dataset.era); }
    else if (b.dataset.currency) { updateSettings({ currency: b.dataset.currency }); }
    else if (b.id === 'toggle-hidden') { showHidden = !showHidden; drawGrid(); return; }
    else if (b.id === 'load-prices') { loadAllPrices(b); return; }
    else return;
    drawFilters(); drawGrid();
  };
  app.oninput = e => {
    if (e.target.id !== 'max-price') return;
    const v = parseFloat(e.target.value);
    filters.maxPrice = Number.isFinite(v) ? v : null;
    drawGrid();
  };
}

let redrawTimer = null;
function tapPip(t, pip) {
  const id = t.dataset.id, card = cards.find(c => c.id === id);
  const wasOwned = t.classList.contains('owned');
  toggleVariant(id, pip.dataset.v);
  const on = isOwned(id, pip.dataset.v);
  pip.classList.toggle('on', on);
  if (on) replay(pip, 'pop');
  const { n, total } = cardStatus(card, visibleVersions(card));
  t.classList.toggle('owned', n > 0);
  t.querySelector('.count-badge').textContent = countBadge(n, total);
  if (n > 0 && !wasOwned) replay(t, 'pop');
  drawProgress();
  // With a status filter the card may leave the grid: let the animation play first.
  if (filters.status !== 'all') { clearTimeout(redrawTimer); redrawTimer = setTimeout(drawGrid, 600); }
}

// ---------- Prices: visible cards only, or all on demand ----------
const queue = []; let running = 0;
function loadDetail(id) {
  if (details.has(id)) return Promise.resolve(details.get(id));
  return new Promise(resolve => { queue.push({ id, resolve }); pump(); });
}
function pump() {
  while (running < 4 && queue.length) {
    const { id, resolve } = queue.shift();
    running++;
    getCard(id).then(d => { details.set(id, d); resolve(d); }, () => resolve(null))
      .finally(() => { running--; pump(); });
  }
}

function fillPrices(id) {
  const card = cards.find(c => c.id === id);
  app.querySelectorAll(`.card-tile[data-id="${CSS.escape(id)}"] .card-price`).forEach(el => {
    const p = cardPrice(card, visibleVersions(card));
    el.textContent = p ? money(p) : "";
  });
}

function observePrices() {
  observer?.disconnect();
  observer = new IntersectionObserver(entries => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      observer.unobserve(en.target);
      const id = en.target.dataset.id;
      if (!details.has(id)) loadDetail(id).then(() => fillPrices(id));
    }
  }, { rootMargin: '200px' });
  app.querySelectorAll('.card-tile').forEach(t => { if (!details.has(t.dataset.id)) observer.observe(t); });
}

async function loadAllPrices(btn) {
  const todo = cards.filter(c => !details.has(c.id));
  let done = 0;
  btn.disabled = true;
  await Promise.all(todo.map(c => loadDetail(c.id).then(() => {
    btn.textContent = `Chargement… ${++done}/${todo.length}`;
  })));
  drawFilters(); drawGrid();
}

// ---------- Detail sheet ----------
async function openDetail(id) {
  const card = cards.find(c => c.id === id);
  const sheet = document.createElement('div');
  sheet.className = 'sheet-backdrop';
  sheet.innerHTML = `<div class="sheet"><button class="sheet-close" aria-label="Fermer">×</button>
    <div class="sheet-body"><p class="empty">Chargement…</p></div></div>`;
  document.body.appendChild(sheet);
  document.body.classList.add('no-scroll');
  requestAnimationFrame(() => sheet.classList.add('open'));

  const close = () => {
    sheet.classList.remove('open');
    document.body.classList.remove('no-scroll');
    setTimeout(() => sheet.remove(), 250);
    drawFilters(); drawGrid();
  };
  sheet.onclick = e => { if (e.target === sheet || e.target.closest('.sheet-close')) close(); };

  const detail = await loadDetail(id);
  const body = sheet.querySelector('.sheet-body');

  const render = () => {
    const owned = getCardState(id)?.variants ?? {};
    body.innerHTML = `
      <div class="sheet-img">${cardImg(card, 'high')}</div>
      <h2>${esc(card.name)}</h2>
      <p class="muted">${esc(setNames[card.setId] ?? card.setId)} · #${esc(card.localId)} · ${card.year || '?'} · ${card.era ?? ''}</p>
      ${detail ? '' : '<p class="muted">Prix indisponibles (hors ligne ?).</p>'}
      <h3>Versions</h3>
      ${versionsOf(card).map(v => {
        const o = owned[v.key], hiddenV = isVariantHidden(id, v.key), famHidden = isFamilyHidden(v);
        return `<div class="variant ${o ? 'on' : ''} ${hiddenV || famHidden ? 'is-hidden' : ''}">
          <div class="variant-row">
            <label><input type="checkbox" data-variant="${esc(v.key)}" ${o ? 'checked' : ''}>
              <span>${esc(v.label)}${o?.qty > 1 ? ` <b>×${o.qty}</b>` : ''}${hiddenV ? ' <small class="muted">(masquée)</small>' : famHidden ? ' <small class="muted">(type masqué dans Réglages)</small>' : ''}</span></label>
            <span class="price">${v.custom ? '' : money(priceOf(card, v.key)) || '—'}</span>
            ${v.custom
              ? `<button class="icon-mini" data-remove-custom="${esc(v.key)}" aria-label="Supprimer">🗑</button>`
              : `<button class="icon-mini" data-hide-v="${esc(v.key)}" aria-label="${hiddenV ? 'Réafficher' : 'Masquer'}">${hiddenV ? '↺' : '⊘'}</button>`}
          </div>
          ${o ? `<div class="condition">
            <select data-cond="${esc(v.key)}">${CONDITIONS.map(c =>
              `<option value="${c}" ${o.condition === c ? 'selected' : ''}>${c === 'GRADED' ? 'Gradée' : c}</option>`).join('')}</select>
            ${o.condition === 'GRADED' ? `<input data-grade="${esc(v.key)}" placeholder="Note (ex. PSA 9)" value="${esc(o.grade)}" maxlength="20">` : ''}
          </div>` : ''}
        </div>`;
      }).join('')}
      <button class="btn-small add-version" id="add-version">+ Ajouter une version</button>
      <p class="muted small">Pour les versions absentes des API : prerelease, staff, league, cosmos holo, tampon…
        · ⊘ masque une version qui n’existe pas vraiment. Prix TCGplayer du marché.</p>
      <button class="btn-danger" id="hide">${isHidden(id) ? 'Réafficher cette carte' : 'Masquer cette carte'}</button>
      <p class="muted small">Une carte ou version masquée ne compte plus dans la progression.</p>`;
  };
  render();

  body.onchange = e => {
    const t = e.target;
    if (t.dataset.variant) setVariant(id, t.dataset.variant, t.checked);
    else if (t.dataset.cond) setCondition(id, t.dataset.cond, t.value, getCardState(id).variants[t.dataset.cond].grade);
    else if (t.dataset.grade) { setCondition(id, t.dataset.grade, 'GRADED', t.value.trim() || null); return; }
    render();
  };
  body.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'hide') { setHidden(id, !isHidden(id)); close(); return; }
    if (b.id === 'add-version') {
      const name = prompt('Nom de la version (ex. Prerelease, Staff, Cosmos holo) ?');
      if (name?.trim()) addCustomVersion(id, name);
    } else if (b.dataset.hideV) {
      setVariantHidden(id, b.dataset.hideV, !isVariantHidden(id, b.dataset.hideV));
    } else if (b.dataset.removeCustom) {
      if (confirm('Supprimer cette version ?')) removeCustomVersion(id, b.dataset.removeCustom);
    } else return;
    render();
  };
}
