// Marché tab: biggest TCGplayer price drops / rises (data/market-movers.json, computed every night by
// tools/market.mjs from tcgcsv; the app never calls tcgcsv). Medians of 7 days, prices >= 5 US$.
import { getState, updateSettings, isOwned, stateRev } from './store.js';
import { visibleVersions } from './collection.js';
import { loadAllCards, trackedPokemon } from './allcards.js';
import { app, setHeader, esc, money } from './ui.js';
import { ebayUrl } from './links.js';

const ERAS = ['WOTC', 'EX', 'DP', 'HGSS', 'BW', 'XY', 'SM', 'SWSH', 'SV', 'ME'];
const TYPES = [['', 'Tous les types'], ['p', 'Promo / tampon'], ['r', 'Reverse'], ['h', 'Holo'], ['u', 'Ultra rare']];
const f = { era: '', type: '', min: null, max: null };
let file = null, token = 0, missing = null, missingLoading = false, missingRev = -1;
const opt = (k, d) => getState().settings[k] ?? d;

const load = () => file ? Promise.resolve(file) : fetch(new URL('../data/market-movers.json', import.meta.url), { cache: 'no-cache' })
  .then(r => r.ok ? r.json() : null).then(d => (file = d)).catch(() => null);

export function renderMarket() {
  const t = ++token;
  setHeader('Marché', false);
  if (!missingLoading && missingRev !== stateRev()) { missing = null; missingRev = stateRev(); } // collection changed since
  app.innerHTML = '<div id="mk-top"></div><div id="mk-body"><p class="empty">Chargement…</p></div>';
  load().then(() => { if (t !== token) return; drawTop(); drawBody(); });
  loadMissing(); // for the "Manquante" badge (saved copy of the cards, no network when complete)
  bind();
}

// "Mes manquantes": TCGplayer keys ("productId|finish") of every version I don't have yet.
function loadMissing() {
  if (missing || missingLoading) return;
  missingLoading = true;
  loadAllCards(d => {
    if (!d.complete) return;
    const keys = new Set();
    for (const dex of d.ids) for (const card of d.byDex[dex] ?? []) for (const v of visibleVersions(card)) {
      if (isOwned(card.id, v.key)) continue;
      const k = v.custom ? (v.tcg?.p && v.tcg?.sub ? `${v.tcg.p}|${v.tcg.sub}` : null) : card.tcg?.ref?.[v.key];
      if (k) keys.add(k);
      if (v.custom && v.tcg?.subs) for (const s of Object.keys(v.tcg.subs)) keys.add(`${v.tcg.p}|${s}`);
    }
    missing = keys; missingLoading = false;
    if (document.getElementById('mk-body') && file) drawBody();
  });
}

function drawTop() {
  const seg = (name, value, options) => `<div class="seg wide-seg">${options.map(([v, l]) =>
    `<button data-${name}="${v}" class="${String(value) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const { currency } = getState().settings;
  document.getElementById('mk-top').innerHTML = !file ? '' : `
    <div class="filter-row">${seg('dir', opt('marketDir', 'down'), [['down', 'Plus grosses baisses'], ['up', 'Plus grosses hausses']])}</div>
    <div class="filter-row">${seg('per', opt('marketPeriod', 30), [[7, '7 j'], [30, '30 j'], [90, '90 j']])}</div>
    <div class="filter-row">${seg('scope', opt('marketScope', 'all'), [['all', 'Tout'], ['lists', 'Mes listes'], ['missing', 'Manquantes']])}</div>
    <details class="li-filters" ${activeFilters() ? 'open' : ''}><summary id="mk-fsum">${filterLabel()}</summary>
      <div class="filter-row">
        <select id="mk-era"><option value="">Toutes les ères</option>${ERAS.map(e => `<option ${f.era === e ? 'selected' : ''}>${e}</option>`).join('')}</select>
        <select id="mk-type">${TYPES.map(([v, l]) => `<option value="${v}" ${f.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      </div>
      <div class="filter-row">
        <label class="price-max">Prix min <input id="mk-min" type="number" inputmode="decimal" min="0" placeholder="${currency}" value="${f.min ?? ''}"></label>
        <label class="price-max">Prix max <input id="mk-max" type="number" inputmode="decimal" min="0" placeholder="${currency}" value="${f.max ?? ''}"></label>
      </div>
      <button class="btn-small" id="mk-reset" type="button">Effacer les filtres</button>
    </details>
    <details class="li-filters"><summary>Comment lire</summary>
      <p class="small">Le % compare le prix TCGplayer médian des 7 derniers jours à celui d'il y a 7, 30 ou 90 jours : une seule vente ne suffit pas à faire bouger une carte. Seules les cartes à 5 $ US ou plus sont suivies. Le prix affiché est le dernier prix du marché, avec le prix d'avant à côté.</p>
      <p class="small">La petite courbe montre les 12 dernières semaines.</p>
      <p class="small"><span class="badge mk-thin">peu de données</span> le prix bouge rarement (peu de ventes) : le mouvement peut venir d'une ou deux ventes.</p>
      <p class="small"><span class="badge mk-thin">marché mince</span> l'annonce la moins chère est très loin du prix du marché : prix fragile, à vérifier sur eBay vendus.</p>
      <p class="small">Ces cartes passent après les cartes fiables. « Mes listes » et « Manquantes » montrent seulement les Pokémon de tes listes. Mis à jour chaque soir.</p>
    </details>`;
}
const activeFilters = () => [f.era, f.type, f.min != null, f.max != null].filter(Boolean).length;
const filterLabel = () => `Filtres${activeFilters() ? ` (${activeFilters()})` : ''}`;

const reliable = r => !r.th && !(r.sp != null && r.sp >= 40);
const rate = () => getState().settings.currency === 'CAD' ? getState().settings.usdToCad || 1 : 1;

function drawBody() {
  const body = document.getElementById('mk-body');
  if (!body) return;
  if (!file) { body.innerHTML = '<p class="empty">Données du marché pas encore disponibles (calculées chaque soir).</p>'; return; }
  const dir = opt('marketDir', 'down'), P = Number(opt('marketPeriod', 30)), scope = opt('marketScope', 'all'), c = 'c' + P;
  const byKey = new Map(file.rows.map(r => [r.k, r]));
  let list;
  if (scope === 'all') list = file.lists[P][dir].map(k => byKey.get(k)).filter(Boolean);
  else {
    // Everything of my Pokémon in the file (the top lists + every tracked card), moving the chosen way.
    list = file.rows.filter(r => r[c] != null && (dir === 'down' ? r[c] <= -1 : r[c] >= 1));
    if (scope === 'lists') { const mine = new Set(trackedPokemon()); list = list.filter(r => r.m || r.d.some(d => mine.has(d))); }
    else { loadMissing(); if (!missing) { body.innerHTML = '<p class="empty">Chargement de tes manquantes…</p>'; return; } list = list.filter(r => missing.has(r.k)); }
  }
  const k = rate();
  list = list.filter(r => (!f.era || r.e === f.era) && (!f.type || r.t.includes(f.type))
    && (f.min == null || r.p / 100 * k >= f.min) && (f.max == null || r.p / 100 * k <= f.max));
  // Reliable cards first, then the biggest move.
  list.sort((a, b) => (reliable(b) - reliable(a)) || (dir === 'down' ? a[c] - b[c] : b[c] - a[c]));
  const mine = new Set(trackedPokemon());
  const tag = r => missing?.has(r.k) ? 'Manquante' : r.m || r.d.some(d => mine.has(d)) ? 'Ma liste' : '';
  const shown = list.slice(0, 300);
  body.innerHTML = `<p class="small muted">${list.length} carte${list.length > 1 ? 's' : ''}${list.length > 300 ? ' (300 premières)' : ''} · ${dir === 'down' ? 'baisse' : 'hausse'} sur ${P} jours · prix du ${esc(dateFr(file.date))}</p>`
    + (shown.length ? `<div class="li-list">${shown.map(r => row(r, c, tag(r))).join('')}</div>`
      : `<p class="empty">${activeFilters() ? 'Aucune carte avec ces filtres.' : scope === 'all' ? 'Aucune carte.' : `Aucune carte de tes listes en ${dir === 'down' ? 'baisse' : 'hausse'} sur ${P} jours.`}</p>`);
}
const dateFr = d => new Date(d + 'T12:00:00Z').toLocaleDateString('fr-CA', { day: 'numeric', month: 'long' });
const VERSION = { 'Normal': 'Normale', 'Holofoil': 'Holo', 'Reverse Holofoil': 'Reverse', 'Unlimited Holofoil': 'Holo Unlimited',
  '1st Edition Holofoil': '1re édition Holo', '1st Edition Normal': '1re édition', 'Unlimited': 'Unlimited', '1st Edition': '1re édition' };
// eBay: name, number and version words, as sellers write them ("Espeon ex 108 30th Celebration", "Torchic 3/12").
function ebayQueryOf(r) {
  const base = r.n.split(' - ')[0].replace(/\s*[([].*$/, '');
  const extra = [...r.n.matchAll(/\(([^)]*)\)|\[([^\]]*)\]/g)].map(m => (m[1] ?? m[2]).trim()).filter(t => !/^\w{0,4}\d+[a-z]?$/i.test(t))
    .map(t => /black star promo/i.test(t) ? 'promo' : t);
  const num = r.no.replace(/\b0+(\d)/g, '$1');
  const fin = /reverse/i.test(r.v) ? 'Reverse' : /1st/i.test(r.v) ? '1st Edition' : '';
  return [base, num, ...extra, fin].join(' ').replace(/\s+/g, ' ').trim();
}

function spark(g, down) {
  const v = g.filter(x => x != null);
  if (v.length < 2) return '';
  const lo = Math.min(...v), hi = Math.max(...v), w = 90, h = 28, n = g.length - 1;
  const pts = g.map((x, i) => x == null ? null : `${(i / n * w).toFixed(1)},${(h - 2 - (hi === lo ? .5 : (x - lo) / (hi - lo)) * (h - 4)).toFixed(1)}`).filter(Boolean);
  return `<svg class="mk-spark ${down ? 'down' : 'up'}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${pts.join(' ')}"/></svg>`;
}

function row(r, c, tag) {
  const pct = r[c], down = pct < 0, before = r.p / (1 + pct / 100);
  const tcg = `https://www.tcgplayer.com/product/${esc(r.k.split('|')[0])}`;
  const badges = [tag ? `<span class="badge mk-mine">${tag}</span>` : '',
    r.th ? '<span class="badge mk-thin">peu de données</span>' : '',
    r.sp != null && r.sp >= 40 ? `<span class="badge mk-thin">marché mince · dès ${money(r.lo / 100)}</span>` : ''].join('');
  return `<div class="li-row">
    <a class="li-main" href="${tcg}" target="_blank" rel="noopener">
      <img class="li-img" src="${esc(r.img)}" alt="" loading="lazy">
      <div class="li-info">
        <div class="li-card">${esc(r.n)}</div>
        <div class="small muted">${esc(r.s)} · ${esc(r.no)} · ${esc(r.e)}</div>
        <div class="li-v">${esc(VERSION[r.v] ?? r.v)}${r.r ? ` · ${esc(r.r)}` : ''}</div>
        <div class="mk-line"><b>${money(r.l / 100)}</b><span class="mk-pct ${down ? 'down' : 'up'}">${pct > 0 ? '+' : ''}${String(pct).replace('.', ',')} %</span></div>
        <div class="mk-line small muted">avant ${money(before / 100)}${spark(r.g, down)}</div>
        ${badges ? `<div class="li-badges">${badges}</div>` : ''}
      </div>
    </a>
    <div class="btn-row mk-links">
      <a class="btn-small" href="${esc(ebayUrl(ebayQueryOf(r), false))}" target="_blank" rel="noopener">eBay en vente</a>
      <a class="btn-small" href="${esc(ebayUrl(ebayQueryOf(r), true))}" target="_blank" rel="noopener">eBay vendus</a>
      <a class="btn-small" href="${tcg}" target="_blank" rel="noopener">TCGplayer</a>
    </div>
  </div>`;
}

function bind() {
  app.onclick = e => {
    if (e.target.id === 'mk-reset') {
      Object.assign(f, { era: '', type: '', min: null, max: null });
      for (const id of ['mk-era', 'mk-type', 'mk-min', 'mk-max']) document.getElementById(id).value = '';
      document.getElementById('mk-fsum').textContent = filterLabel();
      drawBody(); return;
    }
    const b = e.target.closest('button[data-dir],button[data-per],button[data-scope]');
    if (!b) return;
    if (b.dataset.dir) updateSettings({ marketDir: b.dataset.dir });
    if (b.dataset.per) updateSettings({ marketPeriod: Number(b.dataset.per) });
    if (b.dataset.scope) updateSettings({ marketScope: b.dataset.scope });
    for (const x of b.parentElement.children) x.classList.toggle('on', x === b);
    drawBody();
  };
  app.onchange = e => {
    const id = e.target.id, v = e.target.value;
    if (id === 'mk-era') f.era = v;
    else if (id === 'mk-type') f.type = v;
    else if (id === 'mk-min') f.min = v === '' ? null : Number(v);
    else if (id === 'mk-max') f.max = v === '' ? null : Number(v);
    else return;
    document.getElementById('mk-fsum').textContent = filterLabel();
    drawBody();
  };
}
