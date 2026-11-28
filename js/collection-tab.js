// Collection tab: "Classeur" (binder pages of 9 pockets, swipe to turn) or "Grille" (Dex-style tiles).
// Order: Pokémon of my lists in Pokédex order, then release date. Gen 1–9 buttons and a name search jump.
import { getState, updateSettings, isOwned } from './store.js';
import { visibleVersions, tierOfVersion, toggleVersion, valueStats } from './collection.js';
import { loadAllCards, genOf } from './allcards.js';
import { getPokemon, ERAS } from './data.js';
import { getSetNames } from './api.js';
import { app, setHeader, esc, money, toDisplay, cardImg, artwork } from './ui.js';
import { openCardSheet, openQuickMenu, tile, badges, cardStatus, cardPrice, valueLine } from './pokemon-page.js';

const filters = { tier: 'all', eras: new Set(), maxPrice: null };
let data = null, page = 0, token = 0;
const PER_PAGE = 9;

const view = () => getState().settings.collectionView ?? 'binder';
const perVersion = () => getState().settings.binderSlots === 'version';
const pokeName = id => getPokemon(id)?.name ?? '#' + id;
const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Versions shown: visible ones, limited to the chosen level (Cœur / Rare / Tout).
const shownVersions = c => visibleVersions(c).filter(v => filters.tier === 'all' || tierOfVersion(c, v) === filters.tier);
function passes(c, vs) {
  if (filters.eras.size && !filters.eras.has(c.era)) return false;
  if (filters.maxPrice != null) {
    const p = cardPrice(c, vs);
    if (p != null && toDisplay(p) > filters.maxPrice) return false; // unknown price stays visible
  }
  return true;
}

// Pockets in binder order, with the first pocket of each Pokémon and generation.
function pockets() {
  const out = [], firstOfDex = {}, firstOfGen = {}, seen = new Set();
  for (const id of data.ids) {
    for (const c of data.byDex[id] ?? []) {
      const key = id + '|' + c.id;
      if (seen.has(key)) continue;
      seen.add(key);
      const vs = shownVersions(c);
      if (!vs.length || !passes(c, vs)) continue;
      for (const unit of perVersion() ? vs.map(v => [v]) : [vs]) {
        firstOfDex[id] ??= out.length;
        firstOfGen[genOf(id)] ??= out.length;
        out.push({ dex: id, card: c, vs: unit });
      }
    }
  }
  return { list: out, firstOfDex, firstOfGen };
}

export function renderCollection() {
  const t = ++token;
  setHeader('Collection', false);
  app.innerHTML = '<div id="col-value"></div><div id="col-top"></div><div id="col-body"><p class="empty">Chargement des cartes…</p></div>';
  getSetNames().then(() => { if (t === token && data) drawBody(); }).catch(() => {}); // set names for cards without picture
  loadAllCards(d => {
    if (t !== token) return;
    const first = !data;
    data = d;
    if (first || !document.getElementById('col-filters')) drawTop();
    drawBody(d.complete ? '' : `Chargement… ${d.done}/${d.total} Pokémon`);
  });
  bind();
}

function drawTop() {
  const eras = ERAS.filter(e => data.ids.some(id => (data.byDex[id] ?? []).some(c => c.era === e)));
  const gens = [...new Set(data.ids.map(genOf))];
  const { currency } = getState().settings;
  document.getElementById('col-top').innerHTML = `
    <div class="filter-row">
      <div class="seg wide-seg">
        <button data-view="binder" class="${view() === 'binder' ? 'on' : ''}">Classeur</button>
        <button data-view="grid" class="${view() === 'grid' ? 'on' : ''}">Grille</button>
      </div>
    </div>
    <div class="chips gen-chips">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(g =>
      `<button class="chip" data-gen="${g}" ${gens.includes(g) ? '' : 'disabled'}>Gen ${g}</button>`).join('')}</div>
    <div class="filter-row">
      <input id="col-search" type="search" placeholder="Aller à un Pokémon…" autocomplete="off" list="col-names">
      <datalist id="col-names">${data.ids.map(id => `<option value="${esc(pokeName(id))}">`).join('')}</datalist>
    </div>
    <details class="col-filters" id="col-filters">
      <summary>Filtres</summary>
      <div class="filter-row">
        <div class="seg wide-seg tier-seg">${[['all', 'Tout'], ['core', 'Cœur'], ['rare', 'Rare / long terme']].map(([v, l]) =>
          `<button data-tier="${v}" class="${filters.tier === v ? 'on' : ''}">${l}</button>`).join('')}</div>
      </div>
      <div class="chips">${eras.map(e => `<button data-era="${e}" class="chip ${filters.eras.has(e) ? 'on' : ''}">${e}</button>`).join('')}</div>
      <label class="price-max">Prix max
        <input id="col-max" type="number" inputmode="decimal" min="0" step="1" placeholder="${currency}" value="${filters.maxPrice ?? ''}">
      </label>
    </details>`;
}

let current = null;
function drawBody(status = '') {
  const body = document.getElementById('col-body');
  if (!body) return;
  current = pockets();
  const val = document.getElementById('col-value');
  if (val) {
    const v = valueStats(data.ids.flatMap(id => data.byDex[id] ?? []));
    val.innerHTML = v.owned ? `<div class="col-value">${valueLine(v)}<a class="btn-small" href="#/review">Revue des états</a></div>` : '';
  }
  const info = status ? `<p class="muted small">${esc(status)}</p>` : '';
  if (!current.list.length) { body.innerHTML = info + '<p class="empty">Aucune carte avec ces filtres.</p>'; return; }
  if (view() === 'binder') drawBinder(body, info); else drawGrid(body, info);
}

// ---------- Binder ----------
function drawBinder(body, info) {
  const pages = Math.ceil(current.list.length / PER_PAGE);
  page = Math.min(page, pages - 1);
  const slots = current.list.slice(page * PER_PAGE, page * PER_PAGE + PER_PAGE);
  const names = [...new Set(slots.map(s => pokeName(s.dex)))].join(', ');
  body.innerHTML = `${info}
    <div class="binder-head">
      <button class="icon-btn" data-turn="-1" ${page ? '' : 'disabled'} aria-label="Page précédente">‹</button>
      <div><b>Page ${page + 1}</b> / ${pages}<br><span class="muted small">${esc(names)}</span></div>
      <button class="icon-btn" data-turn="1" ${page < pages - 1 ? '' : 'disabled'} aria-label="Page suivante">›</button>
    </div>
    <div class="binder-page" id="binder-page">
      ${slots.map((s, i) => pocket(s, page * PER_PAGE + i)).join('')}
      ${'<div class="pocket empty"></div>'.repeat(PER_PAGE - slots.length)}
    </div>
    <p class="muted small center">Glisse à gauche ou à droite pour tourner les pages.</p>`;
}

function pocket(s, i) {
  const owned = s.vs.some(v => isOwned(s.card.id, v.key));
  const label = perVersion() || s.vs.length === 1 ? s.vs[0].label : '';
  return `<button class="pocket ${owned ? 'owned' : 'missing'}" data-i="${i}">
    ${cardImg(s.card)}
    ${label && perVersion() ? `<span class="pocket-v">${esc(label)}</span>` : ''}
  </button>`;
}

function turn(dir) {
  const pages = Math.ceil(current.list.length / PER_PAGE);
  const next = Math.max(0, Math.min(pages - 1, page + dir));
  if (next === page) return;
  page = next;
  drawBody();
  const el = document.getElementById('binder-page');
  el?.classList.add(dir > 0 ? 'turn-next' : 'turn-prev');
}

// ---------- Grid ----------
function drawGrid(body, info) {
  const groups = new Map();
  for (const s of current.list) (groups.get(s.dex) ?? groups.set(s.dex, []).get(s.dex)).push(s);
  body.innerHTML = info + [...groups].map(([dex, list]) => `
    <section class="col-group" id="dex-${dex}">
      <h2 class="col-group-head"><img src="${artwork(dex)}" alt="" loading="lazy">${esc(pokeName(dex))}
        <span class="muted small">${list.filter(s => s.vs.some(v => isOwned(s.card.id, v.key))).length}/${list.length}</span></h2>
      <div class="card-grid">${list.map(s => tile(s.card, s.vs).replace('class="card-tile', `data-i="${current.list.indexOf(s)}" class="card-tile`)).join('')}</div>
    </section>`).join('');
}

function refreshTile(t) {
  const s = current.list[Number(t.dataset.i)], { n } = cardStatus(s.card, s.vs);
  t.classList.toggle('owned', n > 0);
  t.querySelector('.tile-badges').innerHTML = badges(s.card, s.vs);
}

// ---------- Jumps ----------
function jumpToIndex(i, dex) {
  if (i == null) return;
  if (view() === 'binder') { page = Math.floor(i / PER_PAGE); drawBody(); window.scrollTo(0, 0); }
  else document.getElementById('dex-' + dex)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function jumpToGen(g) {
  const i = current?.firstOfGen[g];
  if (i != null) jumpToIndex(i, current.list[i].dex);
}
function jumpToName(q) {
  const n = norm(q.trim());
  if (!n) return;
  const id = data.ids.find(id => norm(pokeName(id)) === n) ?? data.ids.find(id => norm(pokeName(id)).startsWith(n))
    ?? data.ids.find(id => norm(pokeName(id)).includes(n));
  if (id == null) return;
  const i = current.firstOfDex[id];
  if (i == null) { alert(`Aucune carte de ${pokeName(id)} avec ces filtres.`); return; }
  jumpToIndex(i, id);
}

// ---------- Events ----------
function bind() {
  let start = null, timer = null, longPressed = false, swipedAt = 0;
  app.onpointerdown = e => {
    start = { x: e.clientX, y: e.clientY, binder: !!e.target.closest('#binder-page') };
    longPressed = false;
    const t = e.target.closest('.card-tile[data-i]');
    if (t) timer = setTimeout(() => { timer = null; longPressed = true; quick(t); }, 450);
  };
  app.onpointermove = e => {
    if (timer && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) { clearTimeout(timer); timer = null; }
  };
  app.onpointerup = e => {
    clearTimeout(timer); timer = null;
    // Swipe on the binder page turns it.
    if (start?.binder) {
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) { swipedAt = Date.now(); turn(dx < 0 ? 1 : -1); }
    }
  };
  app.onpointercancel = () => { clearTimeout(timer); timer = null; };
  app.oncontextmenu = e => { if (e.target.closest('.card-tile, .pocket')) e.preventDefault(); };
  app.onclick = e => {
    if (Date.now() - swipedAt < 400) return; // the click that ends a swipe
    const pk = e.target.closest('.pocket[data-i]');
    if (pk) { openCardSheet(current.list[Number(pk.dataset.i)].card, () => drawBody()); return; }
    const t = e.target.closest('.card-tile[data-i]');
    if (t) {
      if (longPressed) { longPressed = false; return; }
      openCardSheet(current.list[Number(t.dataset.i)].card, () => refreshTile(t));
      return;
    }
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.turn) { turn(Number(b.dataset.turn)); return; }
    if (b.dataset.gen) { jumpToGen(Number(b.dataset.gen)); return; }
    if (b.dataset.view) { updateSettings({ collectionView: b.dataset.view }); drawTop(); drawBody(); return; }
    if (b.dataset.tier) filters.tier = b.dataset.tier;
    else if (b.dataset.era) filters.eras.has(b.dataset.era) ? filters.eras.delete(b.dataset.era) : filters.eras.add(b.dataset.era);
    else return;
    page = 0;
    const open = document.getElementById('col-filters')?.open;
    drawTop(); document.getElementById('col-filters').open = open;
    drawBody();
  };
  app.oninput = e => {
    if (e.target.id === 'col-max') {
      const v = parseFloat(e.target.value);
      filters.maxPrice = Number.isFinite(v) ? v : null;
      page = 0; drawBody();
    }
  };
  app.onchange = e => { if (e.target.id === 'col-search') jumpToName(e.target.value); };
  app.onkeydown = e => { if (e.target.id === 'col-search' && e.key === 'Enter') { jumpToName(e.target.value); e.target.blur(); } };
}

function quick(t) {
  const s = current.list[Number(t.dataset.i)];
  if (s.vs.length === 1) { toggleVersion(s.card, s.vs[0]); refreshTile(t); return; }
  openQuickMenu(s.card, s.vs, t, () => refreshTile(t));
}
