// Annonces tab: eBay listings located in Canada for my missing cards (data/listings.bin, filled by
// tools/ebay.mjs, encrypted: decrypted here with the password typed once in Réglages, kept on this phone only).
// Listings read from eBay more than 6 hours ago are not shown (eBay API License). The version is picked here (the app knows my versions), never guessed:
// unclear -> "version à confirmer". Listings of versions I own are left out.
import { getState, getCardState, isOwned, updateSettings, stateRev } from './store.js';
import { visibleVersions, tierOfVersion, priceUSD } from './collection.js';
import { reference, refStatsReady, loadRefStats } from './reference.js';
loadRefStats();
import { versionOf, versionHints, assess } from './listing-match.js';
import { loadAllCards } from './allcards.js';
import { getPokemon } from './data.js';
import { getSetNames } from './api.js';
import { app, setHeader, esc } from './ui.js';
import { openCardSheet } from './pokemon-page.js';
import { unseal } from './seal.js';
import { resetAuctionSales, auctionSalesReady } from './auction-sales.js';
import { alertsReady, sellerSearch, resolveSeller } from './alerts.js';

const SEEN_KEY = 'pokecollect:listings-seen', HIDDEN_KEY = 'pokecollect:listings-hidden';
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
const pokeName = id => getPokemon(id)?.name ?? '#' + id;
const cad = v => v == null ? '—' : 'CA$' + (v < 100 ? v.toFixed(2) : Math.round(v));

const PASS_KEY = 'pokecollect:ebay-pass';
export const getListingsPass = () => { try { return localStorage.getItem(PASS_KEY) || ''; } catch { return ''; } };
export function setListingsPass(p) { try { p ? localStorage.setItem(PASS_KEY, p) : localStorage.removeItem(PASS_KEY); } catch { /* private mode */ } file = null; resetAuctionSales(); }

// file.status: ok | nopass (no password on this phone) | bad (wrong password) | none (no file yet)
let file = null, loading = null;
export function loadListings() {
  if (file) return Promise.resolve(file);
  loading ??= (async () => {
    const empty = status => ({ updated: null, items: [], status });
    const sealed = await fetch('data/listings.bin', { cache: 'no-cache' }).then(r => r.ok ? r.arrayBuffer() : null).catch(() => null);
    if (!sealed) return empty('none');
    const pass = getListingsPass();
    if (!pass) return empty('nopass');
    try {
      const d = await unseal(sealed, pass);
      const stale = new Date(Date.now() - 6 * 3600e3).toISOString();
      return { ...d, items: d.items.filter(x => (x.r ?? '') > stale), status: 'ok' };
    } catch { return empty('bad'); }
  })().then(d => { file = d; loading = null; return d; });
  return loading;
}

const shown = (card, v, versions) => v ? !isOwned(card.id, v.key) && versions.includes(v) : versions.some(x => !isOwned(card.id, x.key));

const COND_NAMES = { NM: 'Near Mint', LP: 'Lightly Played', MP: 'Moderately Played', HP: 'Heavily Played', DMG: 'Damaged' };

// Listings worth showing, with the card, version, prices (CA$) and badges.
// Reference = TCGplayer price of that exact version x the condition's % (not said: counted as LP, to be safe).
// "Bonne affaire": buy-it-now only, clear version, raw card. Under 20 % of the reference: "Écart suspect".
function rows(byDex, items = file?.items ?? []) {
  const s = getState().settings, rate = s.usdToCad, coefs = s.conditionCoefficients, hidden = new Set(read(HIDDEN_KEY, []));
  const out = [];
  for (const l of items) {
    if (hidden.has(l.id) || (l.e && Date.parse(l.e) < Date.now())) continue;
    const card = byDex[l.d]?.find(c => c.id === l.c);
    if (!card || getCardState(card.id)?.hidden) continue;
    const versions = visibleVersions(card);
    // Version read again from the title (strict rules, js/version-rules.js); stored words for older files.
    const { v, base, doubt } = versionOf(l.t ? versionHints(l.t) : l.h ?? [], versions);
    if (!shown(card, v, versions)) continue;
    const toCad = x => x == null ? null : l.cur === 'USD' ? x * rate : x;
    const total = toCad(l.p) + (toCad(l.s) ?? 0);
    // Reference (js/reference.js): eBay sales, else TCGplayer 30-day median, prudent one when "peu de données".
    const rf = v && !l.g ? reference(card, v, l.k ?? 'LP') : null;
    const tcg = rf ? rf.cad / (coefs[l.k ?? 'LP'] ?? 0.7) : null;
    const a = assess({ total, tcg, cond: l.k, coefs, dealPct: s.dealPct, auction: !!l.a, graded: !!l.g, versionKnown: !!v, maxCAD: getCardState(card.id)?.maxCAD });
    out.push({ l, card, v, base, doubt, total, tcg, rf, ...a,
      tier: tierOfVersion(card, v ?? versions.find(x => !isOwned(card.id, x.key))) });
  }
  return out;
}

// Number of listings shown for a card (card sheet), null while not loaded.
export function listingCount(card) {
  if (!file) return null;
  const byDex = Object.fromEntries(file.items.filter(l => l.c === card.id).map(l => [l.d, [card]]));
  return rows(byDex).length;
}

// Session shopping: listings already collected for one version of a card, cheapest vs the reference first.
export async function cardListings(card, v) {
  await loadListings();
  const byDex = Object.fromEntries(file.items.filter(l => l.c === card.id).map(l => [l.d, [card]]));
  return rows(byDex).filter(r => !r.v || r.v.key === v.key)
    .sort((a, b) => (a.diff ?? Infinity) - (b.diff ?? Infinity));
}

// Session shopping, "Par vendeur": buy-it-now listings with a sure version and a seller, by "cardId|versionKey".
export async function listingsByVersion(byDex) {
  await loadListings();
  const out = new Map();
  for (const r of rows(byDex)) {
    if (!r.v || r.doubt || r.l.a || r.l.g || !r.l.sl) continue;
    const k = r.card.id + '|' + r.v.key;
    (out.get(k) ?? out.set(k, []).get(k)).push(r);
  }
  return out;
}

// Accueil: good deals (same rules as the tab), biggest gap first; status of the file.
export async function listingDeals(byDex) {
  await loadListings();
  return { status: file.status, seen: read(SEEN_KEY, null), deals: rows(byDex).filter(r => r.deal).sort((a, b) => a.diff - b.diff) };
}

// Tab badge: listings first seen since my last visit.
export async function updateBadge() {
  const badge = document.getElementById('listings-badge');
  if (!badge) return;
  await loadListings();
  const seen = read(SEEN_KEY, null);
  if (seen == null) { badge.hidden = true; return; } // first time: nothing is "new" yet
  loadAllCards(d => {
    const n = rows(d.byDex).filter(r => r.l.f > seen).length;
    badge.textContent = n > 99 ? '99+' : n; badge.hidden = !n;
    const sub = document.getElementById('sub-badge'); if (sub) { sub.textContent = badge.textContent; sub.hidden = !n; }
  });
}

const filters = { dex: 0, q: 'all', type: 'all', grade: 'all', cond: 'all', tier: 'all', max: null, sort: 'new' };
let lastCardId = null;
let data = null, setNames = {}, list = [], seenAtOpen = null, token = 0, timer = null, filtersOpen = false, toggleBound = false;

// "Vendeur" mode (#/listings/@name): one seller's listings of my missing cards, searched live by my Worker,
// shown like the others and compared with the other eBay listings in Canada. Kept in memory only, never saved.
let sellerMode = null, live = null; // live: { name, loading, items, read, error }
// eBay user ID (lower case, as in ebay.ca/usr/<id>); a pasted profile or store address is accepted.
// ID, profile link or listing link (js/alerts.js parseSeller); a store link is refused with an explanation.
async function goSeller(input) {
  let name;
  try { name = await resolveSeller(input); } catch (err) { alert(err.message); return; }
  if (!name) return;
  const recent = getState().settings.ebaySellers ?? [];
  updateSettings({ ebaySellers: [name, ...recent.filter(x => x.toLowerCase() !== name.toLowerCase())].slice(0, 10) });
  if (live?.name === name && !live.loading) live = null; // same seller again = new search
  const hash = '#/listings/@' + encodeURIComponent(name);
  if (location.hash === hash) renderListings('@' + name); else location.hash = hash;
}
async function runSeller(name, t) {
  live = { name, loading: true };
  try {
    const d = await sellerSearch(name), f = new Date().toISOString();
    live = { name, items: d.items.map(l => ({ ...l, f })), read: d.read, warn: d.warn ?? null };
  } catch (err) { live = { name, error: err.message }; }
  if (t === token && data && file) draw(null);
}

export function renderListings(cardId) {
  const t = ++token;
  sellerMode = cardId?.startsWith('@') ? cardId.slice(1) : null;
  if (sellerMode) cardId = null;
  if (sellerMode && alertsReady() && live?.name !== sellerMode) runSeller(sellerMode, t);
  setHeader('Annonces eBay', !!cardId);
  app.innerHTML = '<div id="li-top"></div><div id="li-body"><p class="empty">Chargement des annonces…</p></div>';
  clearInterval(timer);
  timer = setInterval(() => { if (t !== token || !document.getElementById('li-body')) clearInterval(timer); else tick(); }, 30000);
  getSetNames().then(n => { setNames = n; if (t === token && data) draw(cardId); }).catch(() => {});
  loadListings().then(() => {
    if (t !== token) return;
    seenAtOpen = read(SEEN_KEY, '');
    const newest = (file.items ?? []).reduce((m, x) => x.f > m ? x.f : m, '');
    write(SEEN_KEY, newest || new Date(0).toISOString());
    for (const id of ['listings-badge', 'sub-badge']) { const b = document.getElementById(id); if (b) b.hidden = true; }
    loadAllCards(d => { if (t !== token) return; data = d; dataVer++; draw(cardId); });
  });
  bind(cardId);
}

const ago = iso => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 60 ? `il y a ${m} min` : m < 2880 ? `il y a ${Math.round(m / 60)} h` : `il y a ${Math.round(m / 1440)} jours`;
};
const left = iso => {
  const m = Math.max(0, Math.floor((Date.parse(iso) - Date.now()) / 60000));
  return m >= 1440 ? `${Math.floor(m / 1440)} j ${Math.floor(m % 1440 / 60)} h` : m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};
// Every 30 s: countdowns; an auction that just ended disappears.
function tick() {
  let ended = false;
  for (const el of document.querySelectorAll('[data-end]')) { el.textContent = '⏱ ' + left(el.dataset.end); if (Date.parse(el.dataset.end) < Date.now()) ended = true; }
  if (ended && data) draw(lastCardId);
}

// rows() over thousands of listings: computed again only when something changed (cards, collection or settings,
// hidden listings, listings file), or every 30 s for auctions that ended. Filter and sort taps reuse it.
let dataVer = 0;
const memo = new Map();
function memoRows(items) {
  const key = [dataVer, stateRev(), refStatsReady(), auctionSalesReady(), (() => { const h = read(HIDDEN_KEY, []); return h.length + ':' + h[h.length - 1]; })(), Math.floor(Date.now() / 30000)].join('|');
  const hit = memo.get(items);
  if (hit?.key === key) return hit.out;
  const out = rows(data.byDex, items);
  if (memo.size > 4) memo.clear();
  memo.set(items, { key, out });
  return out;
}

function draw(cardId) {
  const top = document.getElementById('li-top'), body = document.getElementById('li-body');
  if (!top || !body) return;
  lastCardId = cardId;
  const seller = sellerMode, sl = seller && live?.name === seller ? live : null;
  const all = seller ? (sl?.items ? memoRows(sl.items) : []) : memoRows(file?.items ?? []);
  market = seller ? marketOf(memoRows(file?.items ?? [])) : null;
  const soon = getState().settings.soonHours;
  const dexes = [...new Set(all.map(r => r.l.d))].sort((a, b) => a - b);
  // Vendeur mode has no "Nouveautés" (all listings are seen now): that sort shows as "Affaires".
  const shownValue = name => name === 'sort' && seller && filters.sort === 'new' ? 'deal' : filters[name];
  const seg = (name, options) => `<div class="seg wide-seg">${options.map(([v, l]) =>
    `<button data-${name}="${v}" class="${String(shownValue(name)) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const upd = file.status === 'nopass' ? 'Annonces verrouillées : entre leur mot de passe dans Réglages → Annonces eBay.'
    : file.status === 'bad' ? 'Mot de passe des annonces incorrect : corrige-le dans Réglages → Annonces eBay.'
    : file.updated ? `Annonces mises à jour ${ago(file.updated)}` : 'Pas encore d’annonces : la collecte eBay n’a pas encore tourné.';
  const card = cardId && all.find(r => r.card.id === cardId)?.card;
  const active = ['dex', 'q', 'type', 'grade', 'cond', 'tier'].filter(k => filters[k] && filters[k] !== 'all').length + (filters.max != null ? 1 : 0);
  const recent = getState().settings.ebaySellers ?? [];
  const sellerBox = cardId ? '' : `<form class="mi-seller" id="li-seller-form">
      <input id="li-seller" type="text" placeholder="Vendeur : lien d’une annonce, profil ou identifiant" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search" value="${esc(seller ?? '')}">
      <button class="btn-small" type="submit">Chercher</button></form>
    <p class="muted small mi-seller-help">Identifiant de l’adresse ebay.ca/usr/… , pas le nom de la boutique.</p>
    ${recent.length && !seller ? `<div class="chips mi-sellers">${recent.map(n => `<span class="chip"><button data-goseller="${esc(n)}">${esc(n)}</button></span>`).join('')}</div>` : ''}`;
  const head = !seller ? `<div class="filter-row"><p class="muted small">${esc(upd)} · eBay, objets situés au Canada.</p></div>`
    : `<div class="filter-row"><span>Chez <b>${esc(seller)}</b>, en direct${sl?.items ? ` · ${sl.read} annonces lues chez lui` : ''}</span>
      <a class="btn-small" href="#/listings">Toutes les annonces</a></div>
      ${sl?.warn ? `<p class="small li-warn">⚠️ ${esc(sl.warn)}</p>` : ''}
      ${sl?.items ? '<p class="muted small">Comparé au prix TCGplayer et aux autres annonces eBay au Canada. Rien n’est enregistré.</p>' : ''}`;
  top.innerHTML = `${sellerBox}${head}
    ${cardId ? `<div class="filter-row"><span>${card ? esc(card.name) + ' · ' + esc(setNames[card.setId] ?? card.setId) + ' #' + esc(card.localId) : 'Cette carte'}</span>
      <a class="btn-small" href="#/listings">Toutes les annonces</a></div>` : `
    <details class="li-filters" ${filtersOpen ? 'open' : ''}><summary>Filtres${active ? ` (${active})` : ''}</summary>
    <div class="filter-row"><select id="li-dex"><option value="0">Tous les Pokémon</option>
      ${dexes.map(d => `<option value="${d}" ${filters.dex === d ? 'selected' : ''}>${esc(pokeName(d))}</option>`).join('')}</select></div>
    <div class="filter-row">${seg('q', [['all', 'Tout'], ['S', 'Sûr'], ['P', 'Probable']])}</div>
    <div class="filter-row">${seg('type', [['all', 'Tout'], ['F', 'Achat immédiat'], ['A', 'Enchère'], ['soon', 'Fin bientôt']])}</div>
    ${filters.type === 'soon' ? `<div class="filter-row"><label class="price-max">Enchères qui se terminent dans moins de
      <input id="li-soon" type="number" inputmode="decimal" min="0.5" step="0.5" value="${soon}"> h</label></div>` : ''}
    <div class="filter-row">${seg('cond', [['all', 'Tout état'], ['NM', 'NM'], ['LP', 'LP'], ['MP', 'MP'], ['HP', 'HP'], ['DMG', 'DMG'], ['unk', 'Non précisé']])}</div>
    <div class="filter-row">${seg('grade', [['all', 'Tout'], ['raw', 'Raw'], ['graded', 'Gradée']])}</div>
    <div class="filter-row">${seg('tier', [['all', 'Tout'], ['core', 'Cœur'], ['rare', 'Rare']])}</div>
    <div class="filter-row"><label class="price-max">Prix max
      <input id="li-max" type="number" inputmode="decimal" min="0" step="1" placeholder="CA$" value="${filters.max ?? ''}"></label></div>
    </details>
    <div class="filter-row">${seg('sort', seller ? [['deal', 'Affaires'], ['price', 'Prix'], ['end', 'Fin']] : [['new', 'Nouveautés'], ['deal', 'Affaires'], ['price', 'Prix'], ['end', 'Fin']])}</div>`}`;
  list = all.filter(r => (cardId ? r.card.id === cardId : true)
    && (cardId || ((!filters.dex || r.l.d === filters.dex) && (filters.q === 'all' || r.l.q === filters.q)
    && (filters.type === 'all' || (filters.type === 'soon' ? r.l.a && r.l.e && Date.parse(r.l.e) - Date.now() <= soon * 3600e3 : (filters.type === 'A') === !!r.l.a))
    && (filters.cond === 'all' || (!r.l.g && (r.l.k ?? 'unk') === filters.cond))
    && (filters.grade === 'all' || (filters.grade === 'graded') === !!r.l.g)
    && (filters.tier === 'all' || r.tier === filters.tier)
    && (filters.max == null || r.total <= filters.max))));
  const by = {
    new: (a, b) => b.l.f.localeCompare(a.l.f) || (a.diff ?? 99) - (b.diff ?? 99),
    deal: (a, b) => dealKey(a) - dealKey(b),
    price: (a, b) => a.total - b.total,
    end: (a, b) => (a.l.e ? Date.parse(a.l.e) : Infinity) - (b.l.e ? Date.parse(b.l.e) : Infinity),
  }[cardId ? 'price' : filters.type === 'soon' ? 'end' : seller && filters.sort === 'new' ? 'deal' : filters.sort];
  list.sort(by);
  if (seller && !sl?.items) {
    body.innerHTML = !alertsReady() ? '<p class="empty">Recherche en direct : entre l’adresse et le code du Worker dans Réglages → Alertes et vendeur.</p>'
      : sl?.error ? `<p class="empty">✗ ${esc(sl.error)}</p><div class="buy-links"><button class="buy-link" data-goseller="${esc(seller)}">Réessayer</button></div>`
      : '<p class="empty">Recherche chez eBay…</p>';
    return;
  }
  if (seller && !list.length) { body.innerHTML = `<p class="empty">${all.length ? 'Aucune annonce avec ces filtres.' : sl?.read === 0 ? `eBay ne trouve aucune annonce Pokémon chez « ${esc(seller)} ». Vérifie l’identifiant : c’est celui de l’adresse ebay.ca/usr/… (souvent différent du nom affiché de la boutique).` : `${sl?.read ?? 0} annonces lues chez lui, mais aucune de tes versions manquantes en ce moment.`}</p>`; return; }
  if (!list.length) { body.innerHTML = `<p class="empty">${all.length ? 'Aucune annonce avec ces filtres.' : 'Aucune annonce pour tes cartes manquantes pour l’instant.'}</p>`; return; }
  body.innerHTML = `<p class="muted small">${list.length} annonce${list.length > 1 ? 's' : ''}${data.complete ? '' : ' · chargement des cartes…'}</p>
    <div class="li-list">${list.map((r, i) => row(r, i)).join('')}</div>`;
}

// "Affaires" sort: good deals first (biggest gap), then other comparable buy-it-now listings; auctions,
// "à confirmer", graded and suspect gaps last.
// Vendeur mode: the other eBay listings in Canada (file) of the same version, buy-it-now and raw, by condition.
// Not said = counted as LP, like everywhere else. Compared with listings in the same condition or better.
let market = null;
const RANK = { NM: 0, LP: 1, MP: 2, HP: 3, DMG: 4 }, rankOf = k => RANK[k] ?? 1;
function marketOf(fileRows) {
  const m = new Map();
  for (const r of fileRows) if (r.v && !r.l.a && !r.l.g) {
    const key = r.card.id + '|' + r.v.key;
    (m.get(key) ?? m.set(key, []).get(key)).push({ id: r.l.id, total: r.total, rank: rankOf(r.l.k) });
  }
  return m;
}
function marketLine(r) {
  if (!market || r.l.g) return '';
  if (!file) return '';
  if (file.status !== 'ok') return '<div class="li-ref small muted">Annonces du Canada verrouillées (mot de passe dans Réglages) : pas de comparaison eBay.</div>';
  if (!r.v) return '';
  const rank = rankOf(r.l.k), names = ['NM', 'LP ou mieux', 'MP ou mieux', 'HP ou mieux', 'tout état'];
  const others = (market.get(r.card.id + '|' + r.v.key) ?? []).filter(o => o.id !== r.l.id && o.rank <= rank);
  if (!others.length) return `<div class="li-ref small">Ailleurs sur eBay (Canada) : aucune autre annonce de cette version en ${names[rank]}.</div>`;
  const min = Math.min(...others.map(o => o.total)), n = others.length;
  const verdict = r.l.a ? '' : r.total <= min ? ' · <b class="up">la moins chère</b>' : ` · <span class="down">+${cad(r.total - min)} ici</span>`;
  return `<div class="li-ref small">Ailleurs sur eBay (Canada) : dès <b>${cad(min)}</b> · ${n} annonce${n > 1 ? 's' : ''} en ${names[rank]}${verdict}</div>`;
}

const dealKey = r => r.suspect ? 1e6 : !r.l.a && r.v && !r.l.g && r.diff != null ? r.diff : Infinity;

function row(r, i) {
  const { l, card } = r, isNew = !sellerMode && seenAtOpen && l.f > seenAtOpen;
  const pct = Math.round(r.coef * 100);
  const badges = [
    l.q === 'S' ? '<span class="tag li-sure">Sûr</span>' : '<span class="tag li-prob">Probable</span>',
    isNew ? '<span class="tag li-new">Nouveau</span>' : '',
    r.deal ? '<span class="tag li-deal">Bonne affaire</span>' : '',
    r.suspect ? '<span class="tag li-suspect">⚠️ Trop beau : vérifier la version et les photos</span>' : '',
    r.rf?.thin ? '<span class="tag li-suspect">Peu de données</span>' : '',
    l.g ? `<span class="tag li-graded">Gradée ${esc(l.g === 'Gradée' ? '' : l.g)}</span>`
      : l.k ? `<span class="tag li-cond">${l.k} · ${l.ks === 'a' ? 'eBay' : 'titre'}</span>` : '<span class="tag li-cond li-unk">État non précisé</span>',
  ].join('');
  const diff = r.diff == null || l.a ? '' : ` <span class="${r.diff <= 0 ? 'up' : 'down'}">${r.diff > 0 ? '+' : ''}${Math.round(r.diff)} %</span>`;
  const ref = l.g ? '<span class="muted">Gradée : pas comparée au prix raw</span>'
    : !r.v ? '<span class="muted">Version à confirmer : pas de comparaison</span>'
    : r.tcg == null ? '<span class="muted">Pas de prix de référence</span>'
    : `${l.a ? 'Repère ' : ''}${cad(r.tcg)} NM × ${pct} % (${l.k ? r.cond : 'LP par prudence'}) = <b>${cad(r.ref)}</b>${diff}<br><span class="muted small">${esc(r.rf.src)}</span>`;
  const price = l.a ? `Mise actuelle <b>${cad(r.total)}</b>` : `<b>${cad(r.total)}</b>`;
  const bids = l.a ? [l.b != null ? `${l.b} enchère${l.b > 1 ? 's' : ''}` : '', l.bt ? `mise vue ${ago(l.bt)}` : ''].filter(Boolean).join(' · ') : '';
  return `<div class="li-row">
    <a class="li-main" href="https://www.ebay.ca/itm/${esc(l.id)}" target="_blank" rel="noopener">
      ${l.i ? `<img class="li-img" src="${esc(l.i.includes('/') ? l.i : `https://i.ebayimg.com/images/g/${l.i}/s-l225.jpg`)}" alt="" loading="lazy">` : '<div class="li-img"></div>'}
      <div class="li-info">
        <div class="li-card">${esc(card.name)} <span class="muted">· ${esc(setNames[card.setId] ?? card.setId)} #${esc(card.localId)}</span></div>
        <div class="li-v">${r.v ? esc(r.v.label) + (r.base ? ' <small class="muted">(rien de spécial dans le titre)</small>' : '') : `<i>version à confirmer${r.doubt ? ' (' + esc(r.doubt) + ')' : ''}</i>`}</div>
        <div class="li-title muted small">${esc(l.t)}</div>
        <div class="li-badges">${badges}</div>
        <div class="li-prices">${price}${l.s == null ? ' <small class="muted">+ livraison ?</small>' : l.s ? ` <small class="muted">(dont ${cad(l.s)} livraison)</small>` : ' <small class="muted">livraison gratuite</small>'}</div>
        <div class="li-ref small">${ref}</div>${marketLine(r)}
        <div class="li-meta small">${l.a ? `<span data-end="${esc(l.e)}">⏱ ${left(l.e)}</span> · Enchère${bids ? ' · ' + bids : ''}` : 'Achat immédiat' + (l.o ? ' · <b>Offre possible</b>' : '')}</div>
      </div>
    </a>
    <div class="li-actions"><a class="btn-small primary" href="https://www.ebay.ca/itm/${esc(l.id)}" target="_blank" rel="noopener">Voir sur eBay</a>
      <details class="more"><summary>⋯</summary><div><button class="btn-small" data-card="${i}">Fiche de la carte</button><button class="btn-small" data-hide="${esc(l.id)}">Masquer cette annonce</button></div></details></div>
  </div>`;
}

function bind(cardId) {
  app.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.goseller) { goSeller(b.dataset.goseller); return; }
    if (b.dataset.hide) {
      write(HIDDEN_KEY, [...new Set([...read(HIDDEN_KEY, []), b.dataset.hide])].slice(-2000));
      draw(cardId); return;
    }
    if (b.dataset.card) { openCardSheet(list[Number(b.dataset.card)].card, () => draw(cardId)); return; }
    for (const k of ['q', 'type', 'grade', 'cond', 'tier', 'sort']) if (b.dataset[k] != null) { filters[k] = b.dataset[k]; draw(cardId); return; }
  };
  if (!toggleBound) { toggleBound = true; app.addEventListener('toggle', e => { if (e.target.classList?.contains('li-filters')) filtersOpen = e.target.open; }, true); }
  app.onsubmit = e => {
    if (e.target.id !== 'li-seller-form') return;
    e.preventDefault();
    const name = document.getElementById('li-seller').value;
    if (name.trim()) goSeller(name); else location.hash = '#/listings';
  };
  app.onchange = e => {
    if (e.target.id === 'li-dex') { filters.dex = Number(e.target.value); draw(cardId); }
    if (e.target.id === 'li-soon') { const v = parseFloat(e.target.value); if (v > 0) updateSettings({ soonHours: v }); draw(cardId); }
    if (e.target.id === 'li-max') { const v = parseFloat(e.target.value); filters.max = Number.isFinite(v) ? v : null; draw(cardId); }
  };
}
