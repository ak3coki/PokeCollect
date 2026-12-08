// Pokémon page: one tile per card (Dex style). Tap = detail sheet, long press = check a version.
import { getPokemon, ERAS } from './data.js';
import { getSetNames } from './api.js';
import {
  getEntries, versionsOf, visibleVersions, isVersionHidden, progress, isFamilyHidden, toggleVersion, tierOfVersion, masterStats, toCheck,
  priceInfo, priceUSD, versionValue, valueStats,
} from './collection.js';
import {
  addSales, removeSale, getState, getCardState, isOwned, isHidden, isVariantHidden, setVariant, setCondition, setGrade, ensureCustom,
  setHidden, setVariantHidden, addCustomVersion, removeCustomVersion, updateSettings, setManualPrice, setMaxPrice,
} from './store.js';
import { loadListings, listingCount } from './listings-tab.js';
import { reference, loadRefStats, refStatsReady } from './reference.js';
import { salesPanel, salesCount, readRows, extraRow } from './sales.js';
import { loadBulba, refreshBulba } from './bulba.js';
import { linkItem } from './resolve.js';
import { searchText, ebayQuery, gradedQuery, ebayUrl, tcgplayerUrl, priceChartingUrl } from './links.js';
import { app, setHeader, esc, money, toDisplay, cardImg } from './ui.js';

export const CONDITIONS = ['NM', 'LP', 'MP', 'HP', 'DMG', 'GRADED'];
export const condLabel = c => ({ GRADED: 'Gradée', DMG: 'Damaged' }[c] ?? c);
export const GRADERS = ['PSA', 'CGC', 'BGS'];

// Filters stay the same while browsing between Pokémon.
const filters = { status: 'all', tier: 'all', eras: new Set(), maxPrice: null };

let cards = [], setNames = {}, showHidden = false, pageToken = 0, currentDex = null;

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
let checks = [];
async function drawBulba(progressText) {
  const el = document.getElementById('bulba');
  if (!el) return;
  let cat;
  [cat, checks] = await Promise.all([loadBulba(currentDex), toCheck(currentDex, cards)]);
  el.innerHTML = `
    <section class="list-card bulba-box">
      <h2>Catalogue Bulbapedia</h2>
      <p class="muted small">${cat
        ? `Toutes les cartes anglaises et leurs versions spéciales d’après la page « ${esc(cat.page)} ». Mis à jour le ${new Date(cat.fetchedAt).toLocaleDateString('fr-CA', { dateStyle: 'long' })}.`
        : 'Pas encore de catalogue Bulbapedia pour ce Pokémon.'}</p>
      <button class="btn-small" id="bulba-refresh" ${progressText ? 'disabled' : ''}>${progressText ?? (cat ? 'Rafraîchir depuis Bulbapedia' : 'Créer depuis Bulbapedia')}</button>
      ${checks.length ? `<details class="report-list" open><summary>À vérifier (${checks.length})</summary>
        <ul>${checks.map((c, i) => `<li><b>${esc(c.card)}</b> — ${esc(c.what)}
          <br><span class="muted">${esc(c.reason)}</span>
          <br><span class="small">Source${c.sources.length > 1 ? 's' : ''} : ${c.sources.map(s => `<span class="tag ${s === 'TCGplayer' ? 'tcg' : s === 'Bulbapedia' ? 'bulba' : 'dex'}">${esc(s)}</span>`).join(' ')}</span>
          <br><button class="btn-small same-as" data-check="${i}">C’est la même que…</button></li>`).join('')}</ul></details>`
        : cat ? '<p class="muted small">Rien à vérifier.</p>' : ''}
    </section>`;
}

// « C'est la même que… »: pick the card (if the item has none), then the version it really is.
function sameAs(item) {
  if (!item) return;
  const sheet = document.createElement('div');
  sheet.className = 'sheet-backdrop';
  sheet.innerHTML = `<div class="sheet"><button class="sheet-close" aria-label="Fermer">×</button><div class="sheet-body"></div></div>`;
  document.body.appendChild(sheet);
  document.body.classList.add('no-scroll');
  requestAnimationFrame(() => sheet.classList.add('open'));
  const body = sheet.querySelector('.sheet-body');
  const close = () => { sheet.classList.remove('open'); document.body.classList.remove('no-scroll'); setTimeout(() => sheet.remove(), 250); };
  const setLabel = c => `${setNames[c.setId] ?? c.setName ?? c.setId} #${c.localId}`;
  const showCards = () => {
    body.innerHTML = `<h2>C’est la même que…</h2><p class="muted small">${esc(item.card)} — ${esc(item.what)}</p>
      <p>Choisis la carte :</p>${cards.filter(c => !isHidden(c.id)).map(c => `<button class="link-row" data-card="${esc(c.id)}">${esc(c.name)} · ${esc(setLabel(c))}</button>`).join('')}`;
  };
  const showVersions = cardId => {
    const c = cards.find(x => x.id === cardId);
    body.innerHTML = `<h2>C’est la même que…</h2><p class="muted small">${esc(item.card)} — ${esc(item.what)}</p>
      <p>Version de <b>${esc(c.name)} · ${esc(setLabel(c))}</b> :</p>
      ${versionsOf(c).map(v => `<button class="link-row" data-key="${esc(v.key)}" data-card="${esc(c.id)}">${esc(v.label)}</button>`).join('')}
      ${item.cardId ? '' : '<button class="btn-small" data-back="1">← Autre carte</button>'}`;
  };
  item.cardId && cards.some(c => c.id === item.cardId) ? showVersions(item.cardId) : showCards();
  sheet.onclick = e => {
    if (e.target === sheet || e.target.closest('.sheet-close')) { close(); return; }
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.back) showCards();
    else if (b.dataset.key) {
      const c = cards.find(x => x.id === b.dataset.card), v = versionsOf(c).find(x => x.key === b.dataset.key);
      if (v.fromBulba) ensureCustom(c.id, v.key, v.label);
      linkItem(item, c.id, v.key);
      close(); drawGrid(); drawBulba();
    } else if (b.dataset.card) showVersions(b.dataset.card);
  };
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
// "TCGplayer", "prix Dex du 12/11", "manuel"
function sourceText(info) {
  if (!info) return 'aucun prix';
  if (info.source === 'Dex') {
    const d = info.at && new Date(info.at), two = n => String(n).padStart(2, '0');
    return d ? `prix Dex du ${two(d.getDate())}/${two(d.getMonth() + 1)}` : 'prix Dex';
  }
  if (info.source === 'manuel') return 'prix manuel';
  const d = info.at && new Date(info.at), two = n => String(n).padStart(2, '0');
  return d ? `TCGplayer du ${two(d.getDate())}/${two(d.getMonth() + 1)}` : 'TCGplayer';
}

// ---------- Filters ----------
function drawFilters() {
  const { currency } = getState().settings;
  const eras = ERAS.filter(e => cards.some(c => c.era === e));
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
    </div>`;
}

// ---------- Grid ----------
// Dex-style tile: the card, a big check when owned, small round badges (quantity, special versions).
// Tap = detail sheet. Long press = quick check of a version (direct if the card has only one).
const BADGE = { reverse: 'R✦', holo: 'H', firstEdition: '1st', wPromo: 'W' };

// Lowest known USD price among the standard versions (else any version), or null.
export function cardPrice(c, vs) {
  const known = list => list.map(v => priceUSD(c, v)).filter(p => p != null);
  const ps = known(vs.filter(v => !v.custom));
  const all = ps.length ? ps : known(vs);
  return all.length ? Math.min(...all) : null;
}

export function cardStatus(c, vs) {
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
  const s = shown.length > 1 ? 's' : '';

  document.getElementById('grid-wrap').innerHTML = `
    <p class="muted small grid-info">${shown.length} carte${s} affichée${s}
 · appui long pour cocher</p>
    ${shown.length ? `<div class="card-grid">${shown.map(([c, vs]) => tile(c, vs)).join('')}</div>`
      : '<p class="empty">Aucune carte avec ces filtres.</p>'}
    ${hidden.length ? `
      <button class="btn-small toggle-hidden" id="toggle-hidden">
        ${showHidden ? 'Cacher' : 'Voir'} les cartes masquées (${hidden.length})</button>
      ${showHidden ? `<div class="card-grid hidden-grid">${hidden.map(c => tile(c, [])).join('')}</div>` : ''}` : ''}`;
  drawProgress();
}

export function badges(c, vs) {
  const { n, total, owned, qty } = cardStatus(c, vs);
  const out = [];
  if (qty > 1) out.push(`<span class="badge qty">${qty}</span>`);
  for (const v of total > 1 ? owned : []) { // a card with a single version needs no version badge
    if (v.custom) out.push(`<span class="badge custom" title="${esc(v.label)}">★</span>`);
    else if (BADGE[v.key]) out.push(`<span class="badge">${BADGE[v.key]}</span>`);
  }
  if (c.synthetic) out.push(`<span class="badge src" title="${esc(c.sources.join(' + '))}">${c.sources.length}✓</span>`);
  const missing = n > 0 && n < total ? `<span class="badge-missing">${n}/${total}</span>` : '';
  return `<span class="badges">${out.join('')}</span>${missing}`;
}

export function tile(c, vs) {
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
    ${valueLine(valueStats(cards))}
    ${masterLines(masterStats(cards))}`;
}

// "Valeur réelle CA$X · si tout NM CA$Y · N versions sans prix" (owned versions).
export function valueLine(v, label = 'Valeur réelle') {
  if (!v.owned) return '';
  return `<div class="value-line"><span>${label} <b>${money(v.real)}</b></span>
    <span class="muted">Valeur si tout NM ${money(v.nm)}${v.unpriced ? ` · ${v.unpriced} version${v.unpriced > 1 ? 's' : ''} sans prix` : ''}</span></div>`;
}

// Fields of a graded card: company, note, price typed by hand (display currency), eBay sales at that grade.
export function gradedFields(card, key, o, rate) {
  const q = o.gradeCo && o.grade ? gradedQuery(card, o) : null;
  return `<div class="graded">
    <select data-grade-co="${esc(key)}"><option value="">Société…</option>${GRADERS.map(g =>
      `<option ${o.gradeCo === g ? 'selected' : ''}>${g}</option>`).join('')}</select>
    <input data-grade-note="${esc(key)}" placeholder="Note (ex. 9)" value="${esc(o.grade)}" maxlength="8" inputmode="decimal">
    <input data-grade-price="${esc(key)}" type="number" inputmode="decimal" min="0" step="0.01" placeholder="Prix (${getState().settings.currency})"
      value="${o.gradedPrice != null ? (o.gradedPrice * rate).toFixed(2) : ''}">
    ${q ? `<a class="btn-small" href="${esc(ebayUrl(q, true))}" target="_blank" rel="noopener">eBay vendus « ${esc(q)} »</a>` : ''}
  </div>`;
}

// Change handler for the graded fields; true when the event was one of them.
export function onGradedChange(cardId, t, rate) {
  if (t.dataset.gradeCo) setGrade(cardId, t.dataset.gradeCo, { gradeCo: t.value || null });
  else if (t.dataset.gradeNote) setGrade(cardId, t.dataset.gradeNote, { grade: t.value.trim() || null });
  else if (t.dataset.gradePrice) {
    const val = parseFloat(t.value.replace(',', '.'));
    setGrade(cardId, t.dataset.gradePrice, { gradedPrice: Number.isFinite(val) && val >= 0 ? val / rate : null });
  } else return false;
  return true;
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
    else if (b.dataset.check) { sameAs(checks[Number(b.dataset.check)]); return; }
    else if (b.dataset.era) { filters.eras.has(b.dataset.era) ? filters.eras.delete(b.dataset.era) : filters.eras.add(b.dataset.era); }
    else if (b.dataset.currency) { updateSettings({ currency: b.dataset.currency }); }
    else if (b.id === 'toggle-hidden') { showHidden = !showHidden; drawGrid(); return; }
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
  openQuickMenu(card, vs, t, on => refreshTile(t, on));
}

// Small menu of a card's versions to check (long press on a tile, here and in the Collection tab).
export function openQuickMenu(card, vs, t, onChange) {
  document.querySelector('.quick-menu')?.remove();
  const menu = document.createElement('div');
  menu.className = 'quick-menu';
  const draw = () => {
    menu.innerHTML = `<div class="quick-title">${esc(setNames[card.setId] ?? card.setName ?? card.setId)} #${esc(card.localId)}</div>`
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
  pressInfo(menu, '.quick-v', b => [card, vs.find(v => v.key === b.dataset.v)]);
  menu.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('quick-done')) { close(); return; }
    toggleVersion(card, vs.find(v => v.key === b.dataset.v));
    draw();
    const on = isOwned(card.id, b.dataset.v);
    if (on) replay(menu.querySelector(`[data-v="${CSS.escape(b.dataset.v)}"]`), 'pop');
    onChange?.(on);
  };
}

// ---------- Price bubble: long press on a version shows its name, price (CAD) and source ----------
// The tap that ends a long press does not check the version.
function pressInfo(root, selector, resolve) {
  let timer = null, start = null, fired = false;
  root.addEventListener('pointerdown', e => {
    const el = e.target.closest(selector);
    if (!el) return;
    start = { x: e.clientX, y: e.clientY }; fired = false;
    timer = setTimeout(() => { timer = null; fired = true; showBubble(el, ...resolve(el)); }, 450);
  });
  root.addEventListener('pointermove', e => {
    if (timer && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) { clearTimeout(timer); timer = null; }
  });
  const stop = () => { clearTimeout(timer); timer = null; };
  root.addEventListener('pointerup', stop); root.addEventListener('pointercancel', stop);
  root.addEventListener('click', e => {
    if (fired && e.target.closest(selector)) { fired = false; e.preventDefault(); e.stopPropagation(); }
  }, true);
  root.addEventListener('contextmenu', e => { if (e.target.closest(selector)) e.preventDefault(); });
}

function showBubble(el, card, v) {
  if (!v) return;
  document.querySelector('.price-bubble')?.remove();
  const info = priceInfo(card, v), { usdToCad } = getState().settings;
  const b = document.createElement('div');
  b.className = 'price-bubble';
  b.innerHTML = `<b>${esc(v.label)}</b><span class="pb-price">${info ? 'CA$' + (info.usd * usdToCad).toFixed(2) : '—'}</span>
    <small>${esc(sourceText(info))}</small>`;
  document.body.appendChild(b);
  const r = el.getBoundingClientRect(), w = Math.min(240, innerWidth - 24);
  b.style.width = w + 'px';
  b.style.left = Math.max(12, Math.min(innerWidth - w - 12, r.left + r.width / 2 - w / 2)) + 'px';
  const top = r.top - b.offsetHeight - 8;
  b.style.top = (top > 8 ? top : r.bottom + 8) + 'px';
  requestAnimationFrame(() => b.classList.add('open'));
  const close = () => { b.remove(); document.removeEventListener('pointerdown', close, true); };
  setTimeout(() => document.addEventListener('pointerdown', close, true), 0);
  setTimeout(close, 4000);
}

// ---------- Buy / check prices (eBay sold & for sale, TCGplayer, PriceCharting) ----------
function buySection(card) {
  const setName = setNames[card.setId] ?? card.setName ?? '';
  const ext = (href, label) => `<a class="buy-link" href="${esc(href)}" target="_blank" rel="noopener">${label}</a>`;
  const rows = visibleVersions(card).map(v => {
    const q = searchText(card, v, setName), eq = ebayQuery(card, v);
    return `<div class="buy-row"><div class="buy-v">${esc(v.label)}</div>
      <div class="buy-links">${ext(ebayUrl(eq, true), 'eBay vendus')}${ext(ebayUrl(eq, false), 'eBay en vente')}${ext(tcgplayerUrl(card, v, q), 'TCGplayer')}</div></div>`;
  }).join('');
  return `<h3>Acheter / vérifier les prix</h3>${rows}
    <div class="buy-row"><div class="buy-v">Gradées</div><div class="buy-links">${ext(priceChartingUrl(searchText(card, null, setName)), 'PriceCharting')}</div></div>
    <p class="muted small">eBay : ebay.ca, cartes à l’unité, objets situés au Canada.</p>`;
}

// ---------- Detail sheet ----------
const openDetail = id => openCardSheet(cards.find(c => c.id === id), () => { drawFilters(); drawGrid(); });

// Card sheet, from any tab. onClose: redraw what the sheet may have changed.
// Reference price of a version (js/reference.js) and its source, for my card's condition (else LP).
function refLine(card, v, o) {
  const cond = o && o.condition && o.condition !== 'GRADED' ? o.condition : 'LP';
  const r = reference(card, v, cond);
  if (!r) return '';
  const rate = getState().settings.usdToCad || 1.4;
  return `<div class="ref-line small"><span>Référence ${cond} <b>${money(r.cad / rate)}</b></span> <span class="muted">· ${esc(r.src)}</span>${r.thin ? ' <span class="tag li-suspect">Peu de données</span>' : ''}</div>`;
}

export async function openCardSheet(card, onClose) {
  const id = card.id;
  if (!Object.keys(setNames).length) setNames = await getSetNames().catch(() => ({}));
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
    onClose?.();
  };
  sheet.onclick = e => { if (e.target === sheet || e.target.closest('.sheet-close')) close(); };

  const body = sheet.querySelector('.sheet-body');
  const { currency, usdToCad } = getState().settings;
  const rate = currency === 'CAD' ? usdToCad : 1;
  pressInfo(body, '.variant-row label', el => [card, versionsOf(card).find(v => v.key === el.querySelector('input').dataset.variant)]);

  if (!refStatsReady()) loadRefStats().then(() => { if (sheet.isConnected) render(); });
  const openSales = new Set(); // versions whose "Ventes eBay" panel is open
  const render = () => {
    const owned = getCardState(id)?.variants ?? {};
    body.innerHTML = `
      <div class="sheet-img">${cardImg(card, 'high')}</div>
      <h2>${esc(card.name)}</h2>
      <p class="muted">${esc(setNames[card.setId] ?? card.setName ?? card.setId)} · #${esc(card.localId)} · ${card.year || '?'} · ${card.era ?? ''}</p>
      ${card.synthetic ? `<p class="muted small"><span class="tag tcg">${card.sources.length} sources</span> Carte absente des API, confirmée par ${esc(card.sources.join(' + '))} (même set et même numéro).</p>` : ''}
      <h3>Versions</h3>
      ${versionsOf(card).map(v => {
        const o = owned[v.key], hiddenV = isVersionHidden(id, v), famHidden = isFamilyHidden(v);
        const fromBulba = v.fromBulba || v.key.startsWith('b:'), rare = tierOfVersion(card, v) === 'rare';
        const tagBulba = fromBulba && v.bulba, tagTcg = fromBulba && !v.bulba && v.tcg;
        const info = priceInfo(card, v), manual = getCardState(id)?.prices?.[v.key];
        return `<div class="variant ${o ? 'on' : ''} ${hiddenV || famHidden ? 'is-hidden' : ''}">
          <div class="variant-row">
            <label><input type="checkbox" data-variant="${esc(v.key)}" ${o ? 'checked' : ''}>
              <span>${esc(v.label)}${o?.qty > 1 ? ` <b>×${o.qty}</b>` : ''}${tagBulba ? ' <span class="tag bulba">Bulbapedia</span>' : ''}${tagTcg ? ' <span class="tag tcg">TCGplayer</span>' : ''}${rare ? ' <span class="tag rare">Rare</span>' : ''}${hiddenV ? ' <small class="muted">(masquée)</small>' : famHidden ? ' <small class="muted">(type masqué dans Réglages)</small>' : ''}</span></label>
            <span class="price">${info ? money(info.usd) : '—'}${info && info.source !== 'TCGplayer' ? `<small>${esc(sourceText(info))}</small>` : ''}</span>
            ${v.custom && !fromBulba
              ? `<button class="icon-mini" data-remove-custom="${esc(v.key)}" aria-label="Supprimer">🗑</button>`
              : `<button class="icon-mini" data-hide-v="${esc(v.key)}" aria-label="${hiddenV ? 'Réafficher' : 'Masquer'}">${hiddenV ? '↺' : '⊘'}</button>`}
          </div>
          ${refLine(card, v, o)}
          <button class="btn-small sales-toggle" data-sales-toggle="${esc(v.key)}">${openSales.has(v.key) ? '▾' : '▸'} Ventes eBay${salesCount(card, v) ? ` (${salesCount(card, v)})` : ''} · ajouter</button>
          ${openSales.has(v.key) ? salesPanel(card, v) : ''}
          ${v.bulba ? `<div class="bulba-note muted small">Bulbapedia : ${esc(v.bulba.note)}</div>` : ''}
          ${info?.source === 'TCGplayer' ? '' : `<label class="manual-price muted small">Prix manuel (${currency})
            <input type="number" inputmode="decimal" min="0" step="0.01" data-manual="${esc(v.key)}"
              value="${manual != null ? (manual * rate).toFixed(2) : ''}" placeholder="${info ? (info.usd * rate).toFixed(2) : '—'}"></label>`}
          ${o ? `<div class="condition">
            <select data-cond="${esc(v.key)}">${CONDITIONS.map(c =>
              `<option value="${c}" ${(o.condition ?? 'NM') === c ? 'selected' : ''}>${condLabel(c)}</option>`).join('')}</select>
            ${(() => { const val = versionValue(card, v, o); return val && (o.condition ?? 'NM') !== 'NM' ? `<span class="muted small">Valeur réelle ${money(val.real)}</span>` : ''; })()}
            ${o.condition === 'GRADED' ? gradedFields(card, v.key, o, rate) : ''}
          </div>` : ''}
        </div>`;
      }).join('')}
      <button class="btn-small add-version" id="add-version">+ Ajouter une version</button>
      <p class="muted small">Pour les versions absentes des API et de Bulbapedia : prerelease, staff, league, cosmos holo, tampon…
        · ⊘ masque une version qui n’existe pas vraiment. Prix : TCGplayer (mis à jour chaque jour via tcgcsv.com), sinon ton prix manuel, sinon ton export Dex.
        Appui long sur une version : prix en CA$ et sa source.
        « Rare » : version rare (Staff, Championships…) ou plus chère que le seuil choisi dans Réglages.</p>
      ${buySection(card)}
      ${(() => { const n = listingCount(card); return n == null ? '' : `<p class="listing-link">${n
        ? `<a href="#/listings/${encodeURIComponent(id)}" id="to-listings">📣 ${n} annonce${n > 1 ? 's' : ''} au Canada</a>`
        : '<span class="muted small">Aucune annonce eBay au Canada pour tes versions manquantes</span>'}</p>`; })()}
      <label class="field small">Mon prix max (CA$, pour « Bonne affaire »)
        <input type="number" inputmode="decimal" min="0" step="1" id="max-cad" value="${getCardState(id)?.maxCAD ?? ''}" placeholder="—"></label>
      <button class="btn-danger" id="hide">${isHidden(id) ? 'Réafficher cette carte' : 'Masquer cette carte'}</button>
      <p class="muted small">Une carte ou version masquée ne compte plus dans la progression.</p>`;
  };
  render();
  loadListings().then(() => { if (sheet.isConnected) render(); });

  body.onchange = e => {
    const t = e.target;
    if (t.id === 'max-cad') {
      const val = parseFloat(t.value.replace(',', '.'));
      setMaxPrice(id, Number.isFinite(val) && val > 0 ? val : null);
    }
    else if (t.dataset.variant) {
      const v = versionsOf(card).find(x => x.key === t.dataset.variant);
      if (v?.fromBulba) ensureCustom(id, v.key, v.label);
      setVariant(id, t.dataset.variant, t.checked);
    }
    else if (t.dataset.cond) setCondition(id, t.dataset.cond, t.value, getCardState(id).variants[t.dataset.cond].grade);
    else if (onGradedChange(id, t, rate)) { /* saved */ }
    else if (t.dataset.manual) {
      const val = parseFloat(t.value.replace(',', '.'));
      setManualPrice(id, t.dataset.manual, Number.isFinite(val) && val >= 0 ? val / rate : null);
    }
    render();
  };
  body.oninput = e => {
    const r = e.target.closest('.sale-row');
    if (r && e.target.dataset.f === 'p' && e.target.value && !r.nextElementSibling) extraRow(r.closest('[data-sales]'));
  };
  body.onclick = e => {
    if (e.target.closest('#to-listings')) { close(); return; } // the link changes the page
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'hide') { setHidden(id, !isHidden(id)); close(); return; }
    const panel = b.closest('[data-sales]');
    if (b.dataset.salesToggle) { const k = b.dataset.salesToggle; openSales.has(k) ? openSales.delete(k) : openSales.add(k); }
    else if (b.dataset.saleMore != null) { extraRow(panel); return; }
    else if (b.dataset.saleAdd != null) {
      const list = readRows(panel);
      if (!list.length) { alert('Entre au moins un prix.'); return; }
      addSales(id, panel.dataset.sales, list);
    } else if (b.dataset.saleDel) {
      if (!confirm('Supprimer cette vente ?')) return;
      removeSale(id, panel.dataset.sales, Number(b.dataset.saleDel));
    } else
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
