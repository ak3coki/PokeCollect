// Pokémon page: card grid, tap = owned, long press = detail sheet.
import { getPokemon } from './data.js';
import { getPokemonCards, getCard, getSetNames, cardVariants, baseVariant, variantPrice, tcgplayerPrice, VARIANTS } from './api.js';
import { getState, isOwned, isHidden, toggleOwned, setVariant, setCondition, setHidden } from './store.js';
import { app, setHeader, esc, money, cardImg } from './ui.js';

const details = new Map(); // cardId -> TCGdex card detail (variants + prices), loaded on demand
const CONDITIONS = ['NM', 'LP', 'MP', 'HP', 'GRADED'];

let cards = [], setNames = {}, showHidden = false, observer = null;

export async function renderPokemon(dexId) {
  setHeader(getPokemon(dexId)?.name ?? '?', true);
  app.innerHTML = '<p class="empty">Chargement des cartes…</p>';
  showHidden = false;
  try {
    [cards, setNames] = await Promise.all([getPokemonCards(dexId), getSetNames().catch(() => ({}))]);
  } catch {
    app.innerHTML = '<p class="empty">Impossible de charger les cartes. Vérifie ta connexion.</p>';
    return;
  }
  draw();
}

// ---------- Grid ----------
function draw() {
  const visible = cards.filter(c => !isHidden(c.id));
  const hidden = cards.filter(c => isHidden(c.id));
  app.innerHTML = `
    <div class="progress-head" id="progress"></div>
    <div class="card-grid" id="grid">${visible.map(tile).join('')}</div>
    ${hidden.length ? `
      <button class="btn-small toggle-hidden" id="toggle-hidden">
        ${showHidden ? 'Cacher' : 'Voir'} les cartes masquées (${hidden.length})</button>
      ${showHidden ? `<div class="card-grid hidden-grid">${hidden.map(tile).join('')}</div>` : ''}` : ''}`;
  drawProgress();
  bindGrid();
  observePrices();
  const t = document.getElementById('toggle-hidden');
  if (t) t.onclick = () => { showHidden = !showHidden; draw(); };
}

function tile(c) {
  const d = details.get(c.id);
  return `
    <button class="card-tile ${isOwned(c.id) ? 'owned' : ''}" data-id="${esc(c.id)}">
      <div class="card-frame">${cardImg(c)}</div>
      <div class="card-meta">
        <div class="card-set">${esc(setNames[c.setId] ?? c.setId)}</div>
        <div class="card-sub">#${esc(c.localId)} · ${c.year || '?'}</div>
        <div class="card-price">${d ? money(tcgplayerPrice(d)) : ''}</div>
      </div>
    </button>`;
}

function drawProgress() {
  const counted = cards.filter(c => !isHidden(c.id));
  const owned = counted.filter(c => isOwned(c.id)).length;
  const pct = counted.length ? Math.round(owned / counted.length * 100) : 0;
  document.getElementById('progress').innerHTML = `
    <div class="progress-text"><b>${owned}</b> / ${counted.length} cartes <span class="muted">· ${pct}%</span></div>
    <div class="bar"><div style="width:${pct}%"></div></div>`;
}

function refreshTile(id) {
  const el = app.querySelector(`.card-tile[data-id="${CSS.escape(id)}"]`);
  if (el) el.classList.toggle('owned', isOwned(id));
  drawProgress();
}

// Tap toggles ownership; long press (450 ms) opens the detail sheet.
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
}

function tap(el) {
  const id = el.dataset.id;
  toggleOwned(id, details.has(id) ? baseVariant(details.get(id)) : 'normal');
  refreshTile(id);
  if (isOwned(id)) {
    el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
  }
}

// ---------- Prices: only for cards visible on screen ----------
const queue = []; let running = 0;
function loadDetail(id) {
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

function observePrices() {
  observer?.disconnect();
  observer = new IntersectionObserver(entries => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      observer.unobserve(en.target);
      const id = en.target.dataset.id;
      if (details.has(id)) continue;
      loadDetail(id).then(d => {
        const p = en.target.querySelector('.card-price');
        if (d && p) p.textContent = money(tcgplayerPrice(d));
      });
    }
  }, { rootMargin: '200px' });
  app.querySelectorAll('.card-tile').forEach(t => { if (!details.has(t.dataset.id)) observer.observe(t); });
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
    draw();
  };
  sheet.onclick = e => { if (e.target === sheet || e.target.closest('.sheet-close')) close(); };

  const detail = details.get(id) ?? await loadDetail(id);
  const body = sheet.querySelector('.sheet-body');

  const render = () => {
    const owned = getState().cards[id]?.variants ?? {};
    body.innerHTML = `
      <div class="sheet-img">${cardImg(card, 'high')}</div>
      <h2>${esc(card.name)}</h2>
      <p class="muted">${esc(setNames[card.setId] ?? card.setId)} · #${esc(card.localId)} · ${card.year || '?'} · ${card.era ?? ''}</p>
      ${detail ? '' : '<p class="muted">Détails indisponibles (hors ligne ?).</p>'}
      <h3>Variantes possédées</h3>
      ${cardVariants(detail).map(v => {
        const o = owned[v];
        return `<div class="variant ${o ? 'on' : ''}">
          <label class="variant-row">
            <input type="checkbox" data-variant="${v}" ${o ? 'checked' : ''}>
            <span>${VARIANTS[v]}</span>
            <span class="price">${money(variantPrice(detail, v)) || '—'}</span>
          </label>
          ${o ? `<div class="condition">
            <select data-cond="${v}">${CONDITIONS.map(c =>
              `<option value="${c}" ${o.condition === c ? 'selected' : ''}>${c === 'GRADED' ? 'Gradée' : c}</option>`).join('')}</select>
            ${o.condition === 'GRADED' ? `<input data-grade="${v}" placeholder="Note (ex. PSA 9)" value="${esc(o.grade)}" maxlength="20">` : ''}
          </div>` : ''}
        </div>`;
      }).join('')}
      <p class="muted small">Prix TCGplayer (USD, prix du marché).</p>
      <button class="btn-danger" id="hide">${isHidden(id) ? 'Réafficher cette carte' : 'Masquer cette carte'}</button>
      <p class="muted small">Une carte masquée ne compte plus dans la progression.</p>`;
  };
  render();

  body.onchange = e => {
    const t = e.target;
    if (t.dataset.variant) setVariant(id, t.dataset.variant, t.checked);
    else if (t.dataset.cond) setCondition(id, t.dataset.cond, t.value, getState().cards[id].variants[t.dataset.cond].grade);
    else if (t.dataset.grade) { setCondition(id, t.dataset.grade, 'GRADED', t.value.trim() || null); return; }
    render();
  };
  body.onclick = e => {
    if (e.target.id === 'hide') { setHidden(id, !isHidden(id)); close(); }
  };
}
