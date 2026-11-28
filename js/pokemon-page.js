// Pokémon page: one tile per card version, tap = owned, long press = detail sheet.
import { getPokemon, ERAS } from './data.js';
import { getCard, getSetNames, variantPrice, tcgplayerPrice } from './api.js';
import { getEntries, versionsOf, progress } from './collection.js';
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

function passesFilters(card, v) {
  const owned = isOwned(card.id, v.key);
  if (filters.status === 'owned' && !owned) return false;
  if (filters.status === 'missing' && owned) return false;
  if (filters.eras.size && !filters.eras.has(card.era)) return false;
  if (filters.maxPrice != null) {
    const p = priceOf(card, v.key);
    if (p != null && toDisplay(p) > filters.maxPrice) return false; // unknown price stays visible
  }
  return true;
}

// ---------- Grid ----------
function drawGrid() {
  const visible = [], hidden = [];
  for (const c of cards) {
    for (const v of versionsOf(c)) {
      (isHidden(c.id) || isVariantHidden(c.id, v.key) ? hidden : visible).push([c, v]);
    }
  }
  const shown = visible.filter(([c, v]) => passesFilters(c, v));
  const unknown = filters.maxPrice != null ? shown.filter(([c, v]) => priceOf(c, v.key) === undefined).length : 0;

  document.getElementById('grid-wrap').innerHTML = `
    <p class="muted small grid-info">${shown.length} version${shown.length > 1 ? 's' : ''} affichée${shown.length > 1 ? 's' : ''}
      ${unknown ? ` · ${unknown} sans prix chargé` : ''}</p>
    ${shown.length ? `<div class="card-grid">${shown.map(([c, v]) => tile(c, v)).join('')}</div>`
      : '<p class="empty">Aucune carte avec ces filtres.</p>'}
    ${hidden.length ? `
      <button class="btn-small toggle-hidden" id="toggle-hidden">
        ${showHidden ? 'Cacher' : 'Voir'} les versions masquées (${hidden.length})</button>
      ${showHidden ? `<div class="card-grid hidden-grid">${hidden.map(([c, v]) => tile(c, v)).join('')}</div>` : ''}` : ''}`;
  drawProgress();
  observePrices();
}

function tile(c, v) {
  const p = priceOf(c, v.key);
  return `
    <button class="card-tile ${isOwned(c.id, v.key) ? 'owned' : ''}" data-id="${esc(c.id)}" data-v="${esc(v.key)}">
      <div class="card-frame">${cardImg(c)}${v.key !== 'normal' ? `<span class="v-badge ${v.custom ? 'custom' : ''}">${esc(v.label)}</span>` : ''}</div>
      <div class="card-meta">
        <div class="card-set">${esc(setNames[c.setId] ?? c.setId)}</div>
        <div class="card-sub">#${esc(c.localId)} · ${c.year || '?'} · ${esc(v.label)}</div>
        <div class="card-price">${p ? money(p) : ''}</div>
      </div>
    </button>`;
}

function drawProgress() {
  const { owned, total, pct } = progress(cards);
  const mode = getState().settings.progressMode === 'version' ? 'versions' : 'cartes';
  document.getElementById('progress').innerHTML = `
    <div class="progress-text"><b>${owned}</b> / ${total} ${mode} <span class="muted">· ${pct}%</span></div>
    <div class="bar"><div style="width:${pct}%"></div></div>`;
}

// Tap toggles a version; long press (450 ms) opens the detail sheet.
function bindGrid() {
  let timer = null, start = null, longPressed = false, target = null;
  const cancel = () => { clearTimeout(timer); timer = null; };

  app.onpointerdown = e => {
    target = e.target.closest('.card-tile');
    if (!target) return;
    start = { x: e.clientX, y: e.clientY }; longPressed = false;
    timer = setTimeout(() => { longPressed = true; timer = null; openDetail(target.dataset.id); }, 450);
  };
  app.onpointermove = e => {
    if (timer && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) { cancel(); target = null; }
  };
  app.onpointerup = () => {
    if (!target) return;
    const wasTap = timer !== null && !longPressed;
    cancel();
    if (wasTap) tap(target);
    target = null;
  };
  app.onpointercancel = () => { cancel(); target = null; };
  app.oncontextmenu = e => { if (e.target.closest('.card-tile')) e.preventDefault(); };

  app.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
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

function tap(el) {
  const { id, v } = el.dataset;
  toggleVariant(id, v);
  if (filters.status !== 'all') { drawGrid(); return; }
  el.classList.toggle('owned', isOwned(id, v));
  drawProgress();
  if (isOwned(id, v)) { el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }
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
  app.querySelectorAll(`.card-tile[data-id="${CSS.escape(id)}"]`).forEach(t => {
    const p = priceOf(card, t.dataset.v);
    t.querySelector('.card-price').textContent = p ? money(p) : '';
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
        const o = owned[v.key], hiddenV = isVariantHidden(id, v.key);
        return `<div class="variant ${o ? 'on' : ''} ${hiddenV ? 'is-hidden' : ''}">
          <div class="variant-row">
            <label><input type="checkbox" data-variant="${esc(v.key)}" ${o ? 'checked' : ''}>
              <span>${esc(v.label)}${hiddenV ? ' <small class="muted">(masquée)</small>' : ''}</span></label>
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
