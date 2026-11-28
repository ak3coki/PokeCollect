// Pokémon page: one tile per card (Dex style). Tap = detail sheet, long press = check a version.
import { getPokemon, ERAS } from './data.js';
import { getCard, getSetNames, variantPrice, tcgplayerPrice } from './api.js';
import {
  getEntries, versionsOf, visibleVersions, progress, isFamilyHidden, toggleVersion, tierOfVersion, masterStats, toCheck,
} from './collection.js';
import {
  getState, getCardState, isOwned, isHidden, isVariantHidden, setVariant, setCondition, ensureCustom,
  setHidden, setVariantHidden, addCustomVersion, removeCustomVersion, updateSettings,
} from './store.js';
import { loadBulba, refreshBulba } from './bulba.js';
import { app, setHeader, esc, money, toDisplay, cardImg } from './ui.js';

const details = new Map(); // cardId -> TCGdex card detail (prices), loaded on demand
const CONDITIONS = ['NM', 'LP', 'MP', 'HP', 'GRADED'];

// Filters stay the same while browsing between Pokémon.
const filters = { status: 'all', tier: 'all', eras: new Set(), maxPrice: null };

let cards = [], setNames = {}, showHidden = false, observer = null, pageToken = 0, currentDex = null;

// Versions shown in the grid: visible ones, limited to the chosen level (Cœur / Rare / Tout).
const shownVersions = card => visibleVersions(card)
  .filter(v => filters.tier === 'all' || tierOfVersion(card, v) === filters.tier);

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
  currentDex = dexId;
  app.innerHTML = '<div class="progress-head" id="progress"></div><div id="filters"></div><div id="grid-wrap"></div><div id="bulba"></div>';
  drawFilters();
  drawGrid();
  bindGrid();
  drawBulba();
}

// ---------- Bulbapedia catalogue: date, refresh button, things to check ----------
async function drawBulba(progressText) {
  const el = document.getElementById('bulba');
  if (!el) return;
  const [cat, checks] = await Promise.all([loadBulba(currentDex), toCheck(currentDex, cards)]);
  el.innerHTML = `
    <section class="list-card bulba-box">
      <h2>Catalogue Bulbapedia</h2>
      <p class="muted small">${cat
        ? `Toutes les cartes anglaises et leurs versions spéciales d’après la page « ${esc(cat.page)} ». Mis à jour le ${new Date(cat.fetchedAt).toLocaleDateString('fr-CA', { dateStyle: 'long' })}.`
        : 'Pas encore de catalogue Bulbapedia pour ce Pokémon.'}</p>
      <button class="btn-small" id="bulba-refresh" ${progressText ? 'disabled' : ''}>${progressText ?? (cat ? 'Rafraîchir depuis Bulbapedia' : 'Créer depuis Bulbapedia')}</button>
      ${checks.length ? `<details class="report-list" open><summary>À vérifier (${checks.length})</summary>
        <ul>${checks.map(c => `<li><b>${esc(c.card)}</b> — ${esc(c.what)}<br><span class="muted">${esc(c.reason)}</span></li>`).join('')}</ul></details>`
        : cat ? '<p class="muted small">Rien à vérifier.</p>' : ''}
    </section>`;
}

async function runRefresh() {
  const dex = currentDex;
  try {
    await refreshBulba(dex, (n, t) => { if (dex === currentDex) drawBulba(`Bulbapedia… ${n}/${t}`); });
  } catch (e) {
    alert(e.message || 'Bulbapedia ne répond pas. Réessaie plus tard.');
  }
  if (dex === currentDex) renderPokemon(dex);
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
    <div class="filter-row">
      <div class="seg wide-seg tier-seg">
        ${[['all', 'Tout'], ['core', 'Cœur'], ['rare', 'Rare / long terme']].map(([v, l]) =>
          `<button data-tier="${v}" class="${filters.tier === v ? 'on' : ''}">${l}</button>`).join('')}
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
// Dex-style tile: the card, a big check when owned, small round badges (quantity, special versions).
// Tap = detail sheet. Long press = quick check of a version (direct if the card has only one).
const BADGE = { reverse: 'R✦', holo: 'H', firstEdition: '1st', wPromo: 'W' };

// Lowest known USD price among versions; undefined = not loaded yet.
function cardPrice(c, vs) {
  const ps = vs.filter(v => !v.custom).map(v => priceOf(c, v.key));
  if (ps.some(p => p === undefined)) return undefined;
  const known = ps.filter(p => p != null);
  return known.length ? Math.min(...known) : null;
}

function cardStatus(c, vs) {
  const owned = vs.filter(v => isOwned(c.id, v.key));
  const qty = owned.reduce((s, v) => s + (getCardState(c.id).variants[v.key].qty ?? 1), 0);
  return { n: owned.length, total: vs.length, owned, qty };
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
    if (!visibleVersions(c).length) { hidden.push(c); continue; }
    const vs = shownVersions(c);
    if (vs.length) visible.push([c, vs]);
  }
  const shown = visible.filter(([c, vs]) => passesFilters(c, vs));
  const unknown = filters.maxPrice != null ? shown.filter(([c, vs]) => cardPrice(c, vs) === undefined).length : 0;
  const s = shown.length > 1 ? 's' : '';

  document.getElementById('grid-wrap').innerHTML = `
    <p class="muted small grid-info">${shown.length} carte${s} affichée${s}
      ${unknown ? ` · ${unknown} sans prix chargé` : ''} · appui long pour cocher</p>
    ${shown.length ? `<div class="card-grid">${shown.map(([c, vs]) => tile(c, vs)).join('')}</div>`
      : '<p class="empty">Aucune carte avec ces filtres.</p>'}
    ${hidden.length ? `
      <button class="btn-small toggle-hidden" id="toggle-hidden">
        ${showHidden ? 'Cacher' : 'Voir'} les cartes masquées (${hidden.length})</button>
      ${showHidden ? `<div class="card-grid hidden-grid">${hidden.map(c => tile(c, [])).join('')}</div>` : ''}` : ''}`;
  drawProgress();
  observePrices();
}

function badges(c, vs) {
  const { n, total, owned, qty } = cardStatus(c, vs);
  const out = [];
  if (qty > 1) out.push(`<span class="badge qty">${qty}</span>`);
  for (const v of total > 1 ? owned : []) { // a card with a single version needs no version badge
    if (v.custom) out.push(`<span class="badge custom" title="${esc(v.label)}">★</span>`);
    else if (BADGE[v.key]) out.push(`<span class="badge">${BADGE[v.key]}</span>`);
  }
  const missing = n > 0 && n < total ? `<span class="badge-missing">${n}/${total}</span>` : '';
  return `<span class="badges">${out.join('')}</span>${missing}`;
}

function tile(c, vs) {
  const p = cardPrice(c, vs);
  const { n } = cardStatus(c, vs);
  return `
    <div class="card-tile ${n ? 'owned' : ''}" data-id="${esc(c.id)}">
      <div class="card-frame">${cardImg(c)}
        <span class="check" aria-hidden="true">✓</span>
        <span class="tile-badges">${badges(c, vs)}</span>
      </div>
      <div class="card-caption">#${esc(c.localId)} <span class="card-price">${p ? money(p) : ''}</span></div>
    </div>`;
}

function refreshTile(t, pop) {
  const card = cards.find(c => c.id === t.dataset.id), vs = shownVersions(card);
  const { n } = cardStatus(card, vs);
  t.classList.toggle('owned', n > 0);
  t.querySelector('.tile-badges').innerHTML = badges(card, vs);
  if (pop && n > 0) replay(t, 'pop');
  drawProgress();
  // With a status filter the card may leave the grid: let the animation play first.
  if (filters.status !== 'all') { clearTimeout(redrawTimer); redrawTimer = setTimeout(drawGrid, 700); }
}

function drawProgress() {
  const { owned, total, pct } = progress(cards);
  const mode = getState().settings.progressMode === 'version' ? 'versions' : 'cartes';
  document.getElementById('progress').innerHTML = `
    <div class="progress-text"><b>${owned}</b> / ${total} ${mode} <span class="muted">· ${pct}%</span></div>
    <div class="bar"><div style="width:${pct}%"></div></div>
    ${masterLines(masterStats(cards))}`;
}

// Two master set counters (versions) with the estimated price of what is missing.
export function masterLines(m) {
  const line = (label, s) => {
    const pct = s.total ? Math.round(s.owned / s.total * 100) : 0;
    return `<div class="master-line"><span>${label}</span><b>${s.owned}/${s.total}</b>
      <span class="muted">· manque ≈ ${money(s.missingUSD)}${s.unpriced ? ` + ${s.unpriced} sans prix` : ''}</span></div>
      <div class="bar mini"><div style="width:${pct}%"></div></div>`;
  };
  return `<div class="master">${line('Master set cœur', m.core)}${line('Master set complet', m.all)}</div>`;
}

const replay = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };
let redrawTimer = null;

function bindGrid() {
  let timer = null, start = null, longPressed = false;
  const cancel = () => { clearTimeout(timer); timer = null; };

  app.onpointerdown = e => {
    const t = e.target.closest('.card-tile');
    if (!t || t.closest('.hidden-grid')) return;
    start = { x: e.clientX, y: e.clientY }; longPressed = false;
    timer = setTimeout(() => { timer = null; longPressed = true; quickCheck(t); }, 450);
  };
  app.onpointermove = e => {
    if (timer && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancel();
  };
  app.onpointerup = app.onpointercancel = cancel;
  app.oncontextmenu = e => { if (e.target.closest('.card-tile')) e.preventDefault(); };

  app.onclick = e => {
    const t = e.target.closest('.card-tile');
    if (t) {
      if (longPressed) { longPressed = false; return; } // the long press already acted
      openDetail(t.dataset.id); return;
    }
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.status) { filters.status = b.dataset.status; }
    else if (b.dataset.tier) { filters.tier = b.dataset.tier; }
    else if (b.id === 'bulba-refresh') { runRefresh(); return; }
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

// Long press: a card with one version is checked/unchecked right away;
// otherwise a small menu lists its versions to check.
function quickCheck(t) {
  const card = cards.find(c => c.id === t.dataset.id), vs = shownVersions(card);
  if (vs.length === 1) { toggleVersion(card, vs[0]); refreshTile(t, true); return; }

  document.querySelector('.quick-menu')?.remove();
  const menu = document.createElement('div');
  menu.className = 'quick-menu';
  const draw = () => {
    menu.innerHTML = `<div class="quick-title">${esc(setNames[card.setId] ?? card.setId)} #${esc(card.localId)}</div>`
      + vs.map(v => `<button class="quick-v ${v.custom ? 'custom' : ''} ${isOwned(card.id, v.key) ? 'on' : ''}" data-v="${esc(v.key)}">
          <span class="tick">✓</span>${esc(v.label)}</button>`).join('')
      + '<button class="quick-done">OK</button>';
  };
  draw();
  document.body.appendChild(menu);
  const r = t.getBoundingClientRect(), w = Math.min(260, innerWidth - 24);
  menu.style.width = w + 'px';
  menu.style.left = Math.max(12, Math.min(innerWidth - w - 12, r.left + r.width / 2 - w / 2)) + 'px';
  const h = menu.offsetHeight;
  menu.style.top = Math.max(12, Math.min(innerHeight - h - 12, r.top + r.height / 2 - h / 2)) + 'px';
  requestAnimationFrame(() => menu.classList.add('open'));

  const close = () => { menu.remove(); document.removeEventListener('pointerdown', outside, true); };
  // A tap outside only closes the menu (it must not also open a card).
  const swallow = e => { e.stopPropagation(); e.preventDefault(); };
  const outside = e => {
    if (menu.contains(e.target)) return;
    close();
    document.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', swallow, true), 600);
  };
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  menu.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('quick-done')) { close(); return; }
    toggleVersion(card, vs.find(v => v.key === b.dataset.v));
    draw();
    const on = isOwned(card.id, b.dataset.v);
    if (on) replay(menu.querySelector(`[data-v="${CSS.escape(b.dataset.v)}"]`), 'pop');
    refreshTile(t, on);
  };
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
        const fromBulba = v.fromBulba || v.key.startsWith('b:'), rare = tierOfVersion(card, v) === 'rare';
        return `<div class="variant ${o ? 'on' : ''} ${hiddenV || famHidden ? 'is-hidden' : ''}">
          <div class="variant-row">
            <label><input type="checkbox" data-variant="${esc(v.key)}" ${o ? 'checked' : ''}>
              <span>${esc(v.label)}${o?.qty > 1 ? ` <b>×${o.qty}</b>` : ''}${fromBulba ? ' <span class="tag bulba">Bulbapedia</span>' : ''}${rare ? ' <span class="tag rare">Rare</span>' : ''}${hiddenV ? ' <small class="muted">(masquée)</small>' : famHidden ? ' <small class="muted">(type masqué dans Réglages)</small>' : ''}</span></label>
            <span class="price">${v.custom ? '' : money(priceOf(card, v.key)) || '—'}</span>
            ${v.custom && !fromBulba
              ? `<button class="icon-mini" data-remove-custom="${esc(v.key)}" aria-label="Supprimer">🗑</button>`
              : `<button class="icon-mini" data-hide-v="${esc(v.key)}" aria-label="${hiddenV ? 'Réafficher' : 'Masquer'}">${hiddenV ? '↺' : '⊘'}</button>`}
          </div>
          ${v.bulba ? `<div class="bulba-note muted small">Bulbapedia : ${esc(v.bulba.note)}</div>` : ''}
          ${o ? `<div class="condition">
            <select data-cond="${esc(v.key)}">${CONDITIONS.map(c =>
              `<option value="${c}" ${o.condition === c ? 'selected' : ''}>${c === 'GRADED' ? 'Gradée' : c}</option>`).join('')}</select>
            ${o.condition === 'GRADED' ? `<input data-grade="${esc(v.key)}" placeholder="Note (ex. PSA 9)" value="${esc(o.grade)}" maxlength="20">` : ''}
          </div>` : ''}
        </div>`;
      }).join('')}
      <button class="btn-small add-version" id="add-version">+ Ajouter une version</button>
      <p class="muted small">Pour les versions absentes des API et de Bulbapedia : prerelease, staff, league, cosmos holo, tampon…
        · ⊘ masque une version qui n’existe pas vraiment. Prix TCGplayer du marché.
        « Rare » : version rare (Staff, Championships…) ou plus chère que le seuil réglé dans ⚙.</p>
      <button class="btn-danger" id="hide">${isHidden(id) ? 'Réafficher cette carte' : 'Masquer cette carte'}</button>
      <p class="muted small">Une carte ou version masquée ne compte plus dans la progression.</p>`;
  };
  render();

  body.onchange = e => {
    const t = e.target;
    if (t.dataset.variant) {
      const v = versionsOf(card).find(x => x.key === t.dataset.variant);
      if (v?.fromBulba) ensureCustom(id, v.key, v.label);
      setVariant(id, t.dataset.variant, t.checked);
    }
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
