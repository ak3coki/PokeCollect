// Session shopping (#/missing/session): missing versions filtered by era, version type, Pokémon, budget and 90-day
// trend, "Sleepers" sort, grouped eBay searches (names AND numbers, js/session-query.js), a card-by-card work list
// (reference, trend, eBay links, listings already collected, shop offers, "vue"), TCGplayer Mass Entry export and
// saved sessions. No eBay call from here: only search links and the listings the collection already read.
import { getState, updateSettings, isOwned } from './store.js';
import { visibleVersions } from './collection.js';
import { loadAllCards, listMembers } from './allcards.js';
import { getPokemon, ERAS } from './data.js';
import { getSetNames } from './api.js';
import { app, setHeader, esc, cardImg, fold } from './ui.js';
import { openCardSheet } from './pokemon-page.js';
import { searchNumber, ebayQuery, tcgMassUrls, ebaySellerUrl } from './links.js';
import { reference, loadRefStats } from './reference.js';
import { loadHistory } from './value-page.js';
import { cardListings, listingsByVersion } from './listings-tab.js';
import { favSellers } from './sellers.js';
import { cardShopOffers, shopOffersByVersion } from './shops-tab.js';
import { delivered, SHIP_DEFAULT } from './shops-list.js';
import { sessionQueries, sessionUrl, versionTypes, TYPE_WORD } from './session-query.js';

const SEEN_KEY = 'pokecollect:session-seen';
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
const cad = v => v == null ? '—' : 'CA$' + (v < 100 ? v.toFixed(2) : Math.round(v));
const pokeName = id => getPokemon(id)?.name ?? '#' + id;
const eraLabel = e => e === 'MEGA' ? 'ME' : e;

const TYPES = [['normal', 'Normale'], ['holo', 'Holo'], ['reverse', 'Reverse'], ['cosmos', 'Cosmos'], ['first', '1st Edition'],
  ['stamp', 'Tampons / promos'], ['fastfood', 'Fast-food']];
const TRENDS = [['all', 'Toutes'], ['stable', 'Stable'], ['up', 'Hausse'], ['down', 'Baisse']];
export const PRESETS = [
  { name: 'Reverses SM ≤ 40 $', f: { eras: ['SM'], types: ['reverse'], max: 40 } },
  { name: 'League BW/XY', f: { eras: ['BW', 'XY'], types: ['stamp'], word: 'league' } },
  { name: '1st Edition WOTC ≤ 40 $', f: { eras: ['WOTC'], types: ['first'], max: 40 } },
];
const blank = () => ({ eras: [], types: [], who: 'all', min: null, max: null, trend: 'all', word: '', sort: 'sleepers', favOnly: false });
const opts = () => ({ canada: true, bin: false, sold: false, ...getState().settings.sessionOpts });

let f = { ...blank(), ...getState().settings.sessionLast };
let data = null, setNames = {}, items = [], token = 0, hist = new Map(), shown = 60, copied = '';
const extra = new Map(); // card|key -> { listings, offers, open }
let byVersion = null, shopFilter = '', byListing = null, sellerFilter = ''; // shop offers by "cardId|versionKey" (sure version only), shop shown alone

const keep = () => updateSettings({ sessionLast: f });
// From Accueil: these filters (the link then opens #/missing/session).
export function openSession(filters) { f = { ...blank(), ...filters }; keep(); }

// Series key in data/history/ (as js/value-page.js).
const seriesKey = (card, v) => !v.custom ? card.tcg?.ref?.[v.key] ?? null : v.tcg?.p && v.tcg?.sub ? `${v.tcg.p}|${v.tcg.sub}` : null;
// 90-day change in % from the price history (last price vs the last one 90 days or more before), null if unknown.
function trendOf(dex, card, v) {
  const h = hist.get(dex), k = seriesKey(card, v), s = h?.s?.[k];
  if (!s) return null;
  let li = s.length - 1; while (li >= 0 && s[li] == null) li--;
  if (li < 0) return null;
  const lim = new Date(Date.parse(h.dates[li]) - 90 * 864e5).toISOString().slice(0, 10);
  let oi = -1; for (let i = 0; i < li; i++) if (h.dates[i] <= lim && s[i] != null) oi = i;
  return oi < 0 || !s[oi] ? null : (s[li] - s[oi]) / s[oi] * 100;
}
const trendKind = t => t == null ? null : t > 10 ? 'up' : t < -10 ? 'down' : 'stable';
const trendText = t => t == null ? 'tendance inconnue' : `${t >= 0 ? '▲ +' : '▼ −'}${Math.abs(Math.round(t))} % sur 90 j`;

function members() {
  const lists = getState().lists;
  if (f.who.startsWith('l:')) { const l = lists.find(x => x.id === f.who.slice(2)); return l ? new Set(listMembers(l)) : null; }
  if (f.who.startsWith('p:')) return new Set([Number(f.who.slice(2))]);
  return null;
}

function collect() {
  const out = [], seen = new Set(), only = members(), word = f.word.trim().toLowerCase();
  for (const dex of data.ids) {
    if (only && !only.has(dex)) continue;
    for (const card of data.byDex[dex] ?? []) {
      if (f.eras.length && !f.eras.includes(card.era)) continue;
      for (const v of visibleVersions(card)) {
        const key = card.id + '|' + v.key;
        if (seen.has(key) || isOwned(card.id, v.key)) continue;
        seen.add(key);
        if (f.types.length && !versionTypes(v).some(t => f.types.includes(t))) continue;
        if (word && !v.label.toLowerCase().includes(word)) continue;
        const rf = reference(card, v, 'NM'), ref = rf?.nm ?? null;
        if (f.max != null && (ref == null || ref > f.max)) continue;
        if (f.min != null && (ref == null || ref < f.min)) continue;
        const trend = trendOf(dex, card, v);
        if (f.trend !== 'all' && trendKind(trend) !== f.trend) continue;
        out.push({ key, dex, card, v, ref, src: rf?.src ?? '', trend });
      }
    }
  }
  const era = x => ERAS.indexOf(x.card.era), num = x => parseInt(x.card.localId, 10) || 0;
  const bucket = r => r == null ? Infinity : [5, 10, 20, 40, 100].findIndex(b => r < b) >>> 0;
  const calm = t => t == null ? 1 : t >= -10 && t <= 25 ? 0 : 2; // stable or slightly up first
  if (f.sort === 'sleepers') out.sort((a, b) => era(a) - era(b) || bucket(a.ref) - bucket(b.ref) || calm(a.trend) - calm(b.trend) || (a.ref ?? 1e9) - (b.ref ?? 1e9));
  else if (f.sort === 'price') out.sort((a, b) => (a.ref ?? 1e9) - (b.ref ?? 1e9));
  else out.sort((a, b) => a.dex - b.dex || era(a) - era(b) || a.card.setId.localeCompare(b.card.setId) || num(a) - num(b));
  return out;
}

export function renderSession() {
  const t = ++token;
  setHeader('Session shopping', false);
  app.innerHTML = '<div id="se-top"></div><div id="se-body"><p class="empty">Chargement des cartes…</p></div>';
  getSetNames().then(n => { setNames = n; }).catch(() => {});
  loadRefStats().then(() => { if (t === token && data) drawBody(); });
  loadAllCards(d => {
    if (t !== token) return;
    data = d;
    drawTop(); drawBody(d.complete ? '' : `Chargement… ${d.done}/${d.total} Pokémon`);
    if (d.complete && !byListing) listingsByVersion(d.byDex).then(m => { byListing = m; if (t === token) drawBody(); }).catch(() => {});
    if (d.complete && !byVersion) shopOffersByVersion(d).then(m => { byVersion = m; if (t === token) drawBody(); }).catch(() => {});
    if (d.complete) Promise.all(d.ids.filter(id => !hist.has(id)).map(id => loadHistory(id).then(h => hist.set(id, h))))
      .then(() => { if (t === token) drawBody(); });
  });
  bind();
}

function drawTop() {
  const top = document.getElementById('se-top');
  if (!top || !data) return;
  const chip = (attr, v, label, on) => `<button class="chip ${on ? 'on' : ''}" data-${attr}="${v}">${esc(label)}</button>`;
  const eras = ERAS.filter(e => data.ids.some(id => (data.byDex[id] ?? []).some(c => c.era === e)));
  const lists = getState().lists, saved = getState().settings.shopSessions ?? [], o = opts();
  top.innerHTML = `
    <p class="muted small">Sessions</p>
    <div class="chips">${PRESETS.map((p, i) => chip('preset', i, p.name, false)).join('')}
      ${saved.map((p, i) => `${chip('saved', i, '★ ' + p.name, false)}<button class="chip" data-unsave="${i}" aria-label="Supprimer">✕</button>`).join('')}
      <button class="chip" id="se-save">＋ Enregistrer</button><button class="chip" id="se-reset">Tout effacer</button></div>
    ${fold('se-fold', `Filtres <span class="muted">· ${esc(summary())} ✎</span>`, `
    <p class="muted small">Ère</p>
    <div class="chips">${eras.map(e => chip('era', e, eraLabel(e), f.eras.includes(e))).join('')}</div>
    <p class="muted small">Version</p>
    <div class="chips">${TYPES.map(([v, l]) => chip('type', v, l, f.types.includes(v))).join('')}</div>
    <div class="filter-row">
      <select id="se-who">
        <option value="all">Tous mes Pokémon</option>
        <optgroup label="Listes">${lists.map(l => `<option value="l:${esc(l.id)}" ${f.who === 'l:' + l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</optgroup>
        <optgroup label="Pokémon">${data.ids.map(id => `<option value="p:${id}" ${f.who === 'p:' + id ? 'selected' : ''}>${esc(pokeName(id))}</option>`).join('')}</optgroup>
      </select>
      <input id="se-word" type="text" placeholder="Mot de la version (League…)" value="${esc(f.word)}">
    </div>
    <div class="filter-row">
      <label class="price-max">Min <input id="se-min" type="number" inputmode="decimal" min="0" step="1" placeholder="CA$" value="${f.min ?? ''}"></label>
      <label class="price-max">Max <input id="se-max" type="number" inputmode="decimal" min="0" step="1" placeholder="CA$" value="${f.max ?? ''}"></label>
    </div>
    <p class="muted small">Tendance 90 jours</p>
    <div class="seg wide-seg">${TRENDS.map(([v, l]) => `<button data-trend="${v}" class="${f.trend === v ? 'on' : ''}">${l}</button>`).join('')}</div>
    <p class="muted small">Tri</p>
    <div class="seg wide-seg">${[['sleepers', 'Sleepers'], ['price', 'Prix ↑'], ['pokemon', 'Pokémon']].map(([v, l]) => `<button data-sort="${v}" class="${f.sort === v ? 'on' : ''}">${l}</button>`).join('')}</div>
    <p class="muted small">Recherche eBay</p>
    <div class="chips">${chip('favonly', 1, '⭐ Seulement chez mes vendeurs favoris', f.favOnly)}</div>
    <div class="chips">${chip('opt', 'canada', 'Canada seulement', o.canada)}${chip('opt', 'bin', 'Achat immédiat', o.bin)}${chip('opt', 'sold', 'Vendus', o.sold)}</div>`)}`;
}

// One line: "SM · Reverse · ≤ 40 $ · Sleepers" (also on Accueil).
export function summary() {
  const lists = getState().lists;
  const who = f.who.startsWith('l:') ? lists.find(l => l.id === f.who.slice(2))?.name : f.who.startsWith('p:') ? pokeName(Number(f.who.slice(2))) : '';
  return [f.eras.map(eraLabel).join('/'), f.types.map(t => TYPES.find(x => x[0] === t)?.[1]).join('/'), who, f.word,
    f.min != null ? `≥ ${f.min} $` : '', f.max != null ? `≤ ${f.max} $` : '', f.trend !== 'all' ? TRENDS.find(x => x[0] === f.trend)[1].toLowerCase() : '',
    f.favOnly ? '⭐ favoris' : '', { sleepers: 'Sleepers', price: 'prix ↑', pokemon: 'par Pokémon' }[f.sort]].filter(Boolean).join(' · ') || 'tout';
}

const maxLen = () => getState().settings.ebayMaxLen ?? 100;
function searches() {
  const kw = [f.types.length === 1 ? TYPE_WORD[f.types[0]] : '', f.word.trim()].filter(Boolean).join(' ');
  const byDex = [...items].sort((a, b) => a.dex - b.dex);
  return sessionQueries(byDex.map(x => ({ name: pokeName(x.dex), number: searchNumber(x.card) })), maxLen(), kw);
}

// Shops with the most cards of this session in stock: cheapest offer per card, one shipping per order
// (free shipping threshold applied on the order), vs the sum of the references.
function shopRanking(all) {
  const shipDef = getState().settings.shopShip ?? SHIP_DEFAULT, per = new Map();
  for (const x of all) {
    const best = new Map();
    for (const r of byVersion?.get(x.key) ?? []) if (!best.has(r.shop.id) || r.l.p < best.get(r.shop.id).l.p) best.set(r.shop.id, r);
    for (const [id, r] of best) {
      const s = per.get(id) ?? per.set(id, { shop: r.shop, n: 0, sum: 0, ref: 0 }).get(id);
      s.n++; s.sum += r.l.p; s.ref += x.ref ?? 0;
    }
  }
  return [...per.values()].map(s => ({ ...s, dl: delivered(s.sum, s.shop, shipDef) })).sort((a, b) => b.n - a.n || a.dl.total - b.dl.total);
}
// eBay sellers (buy-it-now listings already collected, sure version): cheapest listing per card, and the shipping
// estimated if the cards are bought together (cards + the highest shipping of them; to check on the seller's page).
const listingAt = (x, id) => (byListing?.get(x.key) ?? []).filter(r => r.l.sl === id).sort((a, b) => a.total - b.total)[0];
const favSet = () => new Set(favSellers());
function sellerRanking(all, onlyFav) {
  const rate = getState().settings.usdToCad || 1.4, per = new Map(), favs = favSet();
  for (const x of all) {
    const best = new Map();
    for (const r of byListing?.get(x.key) ?? []) if (!best.has(r.l.sl) || r.total < best.get(r.l.sl).total) best.set(r.l.sl, r);
    for (const [id, r] of best) {
      if (onlyFav && !favs.has(id)) continue;
      const ship = r.l.s == null ? null : r.l.cur === 'USD' ? r.l.s * rate : r.l.s;
      const s = per.get(id) ?? per.set(id, { id, n: 0, sum: 0, cards: 0, maxShip: 0, shipUnknown: 0, ref: 0 }).get(id);
      s.n++; s.sum += r.total; s.cards += r.total - (ship ?? 0); s.maxShip = Math.max(s.maxShip, ship ?? 0); if (ship == null) s.shipUnknown++; s.ref += x.ref ?? 0;
    }
  }
  return [...per.values()].sort((a, b) => b.n - a.n || a.sum - b.sum);
}
function sellerPanel(all) {
  if (!byListing) return '';
  const list = sellerRanking(all, f.favOnly), favs = favSet();
  if (!list.length) return `<p class="small muted">${f.favOnly ? 'Aucune annonce de tes vendeurs favoris pour ces cartes.' : 'Aucune annonce collectée pour ces cartes.'}</p>`;
  return `<details class="se-shops" ${sellerFilter ? 'open' : ''}><summary><b>👤 Par vendeur eBay</b> <span class="muted small">${list.length} vendeur${list.length > 1 ? 's' : ''}</span></summary>
    ${list.slice(0, 15).map(s => `<div class="li-row se-shop${sellerFilter === s.id ? ' on' : ''}">
      <button class="se-sellerbtn" data-sellerf="${esc(s.id)}"><b>${favs.has(s.id) ? '⭐ ' : ''}${esc(s.id)}</b> · ${s.n} carte${s.n > 1 ? 's' : ''}<br>
      <span class="small">${cad(s.sum)} annonce par annonce · <b>≈ ${cad(s.cards + s.maxShip)}</b> port estimé si groupé${s.shipUnknown ? ' (+ port inconnu sur ' + s.shipUnknown + ')' : ''}
      <span class="muted">· réf. ${cad(s.ref)}</span></span></button>
      <div class="buy-links">${searches().map((q, i, all) => `<a class="buy-link" href="${esc(ebaySellerUrl(q, s.id))}" target="_blank" rel="noopener">Ces cartes chez lui sur eBay${all.length > 1 ? ` ${i + 1}/${all.length}` : ''}</a>`).join('')}
      <a class="buy-link" href="https://www.ebay.ca/usr/${encodeURIComponent(s.id)}" target="_blank" rel="noopener">Profil (politique d’envoi)</a></div></div>`).join('')}
    <p class="small muted">Port groupé estimé = prix des cartes + le port le plus élevé d’entre elles. Vérifie sa politique d’envoi sur sa page. Tape un vendeur pour ne voir que ses cartes.</p></details>`;
}

const offerAt = (x, shopId) => (byVersion?.get(x.key) ?? []).filter(r => r.shop.id === shopId).sort((a, b) => a.l.p - b.l.p)[0];

function shopPanel(all) {
  if (!byVersion) return '<p class="small muted">Boutiques : chargement (ou mot de passe des annonces absent dans Réglages)…</p>';
  const list = shopRanking(all);
  if (!list.length) return '<p class="small muted">Aucune carte de cette session en stock dans tes boutiques.</p>';
  return `<details class="se-shops" ${shopFilter ? 'open' : ''}><summary><b>🏪 Boutiques</b> <span class="muted small">${list[0].shop.name} en a le plus (${list[0].n})</span></summary>
    ${list.map(s => `<button class="li-row se-shop${shopFilter === s.shop.id ? ' on' : ''}" data-shopf="${esc(s.shop.id)}">
      <b>${esc(s.shop.name)}</b> · ${s.n} carte${s.n > 1 ? 's' : ''}<br>
      <span class="small">${cad(s.sum)} + port ${s.dl.ship ? cad(s.dl.ship) + (s.dl.known ? '' : ' (estimé)') : 'offert'} = <b>${cad(s.dl.total)}</b>
      <span class="muted">· réf. ${cad(s.ref)}</span></span></button>`).join('')}
    <p class="small muted">Prix le plus bas de chaque carte (tous états), un seul port par commande. Tape une boutique pour ne voir que ses cartes.</p></details>`;
}

function drawBody(status = '') {
  const body = document.getElementById('se-body');
  if (!body || !data) return;
  const all = collect();
  const favs = favSet();
  const pool = f.favOnly ? all.filter(x => (byListing?.get(x.key) ?? []).some(r => favs.has(r.l.sl))) : all;
  items = pool.filter(x => (!shopFilter || offerAt(x, shopFilter)) && (!sellerFilter || listingAt(x, sellerFilter)));
  const total = items.reduce((s, x) => s + (x.ref ?? 0), 0), unpriced = items.filter(x => x.ref == null).length;
  const head = (status ? `<p class="muted small">${esc(status)}</p>` : '')
    + `<p><b>${items.length} carte${items.length > 1 ? 's' : ''}</b> · coût estimé ≈ <b>${cad(total)}</b>${unpriced ? ` + ${unpriced} sans référence` : ''}
       <span class="muted small">(somme des références NM)</span></p>`;
  if (!items.length) { body.innerHTML = head + shopPanel(pool) + sellerPanel(pool) + '<p class="empty">Aucune carte avec ces filtres.</p>'; return; }
  const qs = searches(), o = opts();
  const link = (q, i) => `<a class="buy-link" href="${esc(sessionUrl(q, o))}" target="_blank" rel="noopener">${qs.length > 1 ? `Recherche ${i + 1}/${qs.length}` : 'Chercher sur eBay'}${o.sold ? ' (vendus)' : ''}</a>`;
  const seen = new Set(read(SEEN_KEY, []));
  body.innerHTML = head + shopPanel(pool) + sellerPanel(pool) + `
    <div class="buy-links">${qs.map(link).join('')}</div>
    <details class="small muted"><summary>Voir les recherches</summary>${qs.map((q, i) => `<p>${i + 1}. ${esc(q)}</p>`).join('')}</details>
    <div class="filter-row"><button class="btn-small" id="se-copy">${copied || 'Copier pour TCGplayer Mass Entry'}</button></div>
    <div id="se-mass"></div>
    <div class="se-list">${items.slice(0, shown).map(x => row(x, seen.has(x.key))).join('')}</div>
    ${items.length > shown ? `<button class="btn-small" id="se-more">Afficher ${Math.min(60, items.length - shown)} de plus (${items.length - shown} restantes)</button>` : ''}`;
  for (const x of items.slice(0, shown)) fillListings(x);
}

function row(x, isSeen) {
  const o = opts(), q = ebayQuery(x.card, x.v), e = extra.get(x.key);
  const set = setNames[x.card.setId] ?? x.card.setName ?? x.card.setId;
  return `<div class="li-row se-row${isSeen ? ' se-seen' : ''}" data-key="${esc(x.key)}">
    <button class="se-img" data-open="${esc(x.key)}">${cardImg(x.card)}</button>
    <div class="se-info">
      <b>${esc(x.card.name)}</b> <span class="muted small">${esc(set)} · #${esc(x.card.localId)} · ${esc(eraLabel(x.card.era))}</span><br>
      <span>${esc(x.v.label)}</span><br>
      <span><b>${cad(x.ref)}</b> <span class="muted small">${esc(x.src)}</span></span><br>
      ${sellerFilter ? (r => r ? `<a class="small" href="https://www.ebay.ca/itm/${esc(r.l.id)}" target="_blank" rel="noopener">👤 ${esc(r.l.sl)} : <b>${cad(r.total)}</b> ${esc(r.l.k ?? '')}</a><br>` : '')(listingAt(x, sellerFilter)) : ''}
      ${shopFilter ? (r => r ? `<a class="small" href="${esc(r.shop.url)}/products/${esc(r.l.u)}" target="_blank" rel="noopener">🏪 ${esc(r.shop.name)} : <b>${cad(r.l.p)}</b> ${esc(r.l.k ?? '')}</a><br>` : '')(offerAt(x, shopFilter)) : ''}
      <span class="small ${x.trend == null ? 'muted' : x.trend >= 0 ? 'up' : 'down'}">${trendText(x.trend)}</span>
      <div class="buy-links">
        <a class="buy-link primary" href="${esc(sessionUrl(q, { ...o, sold: false }))}" target="_blank" rel="noopener">eBay en vente</a>
        <button class="buy-link" data-shops="${esc(x.key)}">🏪 Boutiques</button>
        <label class="small"><input type="checkbox" data-seen="${esc(x.key)}" ${isSeen ? 'checked' : ''}> vue</label>
        <details class="more"><summary>⋯</summary><div><a class="buy-link" href="${esc(sessionUrl(q, { ...o, sold: true }))}" target="_blank" rel="noopener">eBay vendus</a>
          <button class="buy-link" data-open="${esc(x.key)}">Fiche de la carte</button></div></details>
      </div>
      <div class="se-extra" id="se-x-${esc(x.key)}">${extraHtml(e)}</div>
    </div></div>`;
}

const gap = d => d == null ? '' : ` <span class="${d <= 0 ? 'up' : 'muted'}">${d > 0 ? '+' : '−'}${Math.abs(Math.round(d))} %</span>`;
function extraHtml(e) {
  if (!e) return '';
  let h = '';
  if (e.listings?.length) h += `<p class="small muted">Annonces déjà collectées (${e.listings.length})</p>` + e.listings.slice(0, 5).map(r =>
    `<a class="small se-offer" href="https://www.ebay.ca/itm/${esc(r.l.id)}" target="_blank" rel="noopener">${cad(r.total)} ${esc(r.l.k ?? '')}${r.l.a ? ' · enchère' : ''}${gap(r.diff)}</a>`).join('');
  if (e.open) h += e.offers == null ? '<p class="small muted">Boutiques…</p>'
    : !e.offers.length ? '<p class="small muted">Aucune offre en stock dans tes boutiques.</p>'
    : `<p class="small muted">Boutiques (${e.offers.length})</p>` + e.offers.slice(0, 5).map(r =>
      `<a class="small se-offer" href="${esc(r.shop.url)}/products/${esc(r.l.u)}" target="_blank" rel="noopener">${esc(r.shop.name)} · <b>${cad(r.l.p)}</b> ${esc(r.l.k ?? '')} <span class="muted">+ port ${r.dl.ship ? cad(r.dl.ship) + (r.dl.known ? '' : ' estimé') : 'offert'}</span>${r.v ? '' : ' <span class="muted">(version à vérifier)</span>'}</a>`).join('');
  return h;
}
const redrawExtra = key => { const el = document.getElementById('se-x-' + key); if (el) el.innerHTML = extraHtml(extra.get(key)); };

function fillListings(x) {
  const e = extra.get(x.key) ?? {};
  if (e.listings) return;
  extra.set(x.key, e);
  cardListings(x.card, x.v).then(list => { e.listings = list; redrawExtra(x.key); }).catch(() => { e.listings = []; });
}

async function copyMass(btn) {
  const lines = [...new Set(items.map(x => x.v.custom ? x.v.tcg?.mass : x.card.tcg?.mass).filter(Boolean).map(m => '1 ' + m))];
  const none = items.length - items.filter(x => x.v.custom ? x.v.tcg?.mass : x.card.tcg?.mass).length;
  const text = lines.join('\n');
  try { await navigator.clipboard.writeText(text); }
  catch { const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); }
  copied = `✓ ${lines.length} lignes copiées`; btn.textContent = copied;
  setTimeout(() => { copied = ''; }, 4000);
  const urls = tcgMassUrls(lines);
  document.getElementById('se-mass').innerHTML = `<div class="buy-links">${urls.map((u, i) => `<a class="buy-link" href="${esc(u)}" target="_blank" rel="noopener">TCGplayer${urls.length > 1 ? ` ${i + 1}/${urls.length}` : ''}</a>`).join('')}</div>
    ${none ? `<p class="small muted">${none} carte(s) sans fiche TCGplayer, pas dans la liste.</p>` : ''}`;
}

const refresh = () => { keep(); shown = 60; drawTop(); drawBody(); };
const toggle = (arr, v) => arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v];

function bind() {
  app.onclick = e => {
    const b = e.target.closest('button,[data-seen]');
    if (!b) return;
    const d = b.dataset;
    if (d.seen) {
      const s = new Set(read(SEEN_KEY, []));
      b.checked ? s.add(d.seen) : s.delete(d.seen);
      write(SEEN_KEY, [...s].slice(-3000));
      b.closest('.se-row')?.classList.toggle('se-seen', b.checked);
      return;
    }
    if (d.open) { const x = items.find(i => i.key === d.open); if (x) openCardSheet(x.card, () => drawBody()); return; }
    if (d.shops) {
      const x = items.find(i => i.key === d.shops), ex = extra.get(d.shops) ?? {};
      extra.set(d.shops, ex); ex.open = !ex.open; redrawExtra(d.shops);
      if (ex.open && ex.offers == null && x) cardShopOffers(x.card, x.v, data).then(r => { ex.offers = r; redrawExtra(d.shops); }).catch(() => { ex.offers = []; redrawExtra(d.shops); });
      return;
    }
    if (d.sellerf) { sellerFilter = sellerFilter === d.sellerf ? '' : d.sellerf; shown = 60; drawBody(); return; }
    if (d.favonly) { f.favOnly = !f.favOnly; refresh(); return; }
    if (d.shopf) { shopFilter = shopFilter === d.shopf ? '' : d.shopf; shown = 60; drawBody(); return; }
    if (b.id === 'se-copy') { copyMass(b); return; }
    if (b.id === 'se-more') { shown += 60; drawBody(); return; }
    if (b.id === 'se-reset') { f = blank(); refresh(); return; }
    if (b.id === 'se-save') {
      const name = prompt('Nom de la session', '');
      if (name?.trim()) updateSettings({ shopSessions: [...(getState().settings.shopSessions ?? []), { name: name.trim().slice(0, 40), f: { ...f } }].slice(-20) });
      drawTop(); return;
    }
    if (d.preset != null) { f = { ...blank(), ...PRESETS[Number(d.preset)].f }; refresh(); return; }
    if (d.saved != null) { f = { ...blank(), ...(getState().settings.shopSessions ?? [])[Number(d.saved)]?.f }; refresh(); return; }
    if (d.unsave != null) { updateSettings({ shopSessions: (getState().settings.shopSessions ?? []).filter((_, i) => i !== Number(d.unsave)) }); drawTop(); return; }
    if (d.era) f.eras = toggle(f.eras, d.era);
    else if (d.type) f.types = toggle(f.types, d.type);
    else if (d.trend) f.trend = d.trend;
    else if (d.sort) f.sort = d.sort;
    else if (d.opt) { const o = opts(); updateSettings({ sessionOpts: { ...o, [d.opt]: !o[d.opt] } }); drawTop(); drawBody(); return; }
    else return;
    refresh();
  };
  let timer = null;
  app.oninput = e => {
    const id = e.target.id;
    if (id === 'se-min' || id === 'se-max') { const v = parseFloat(e.target.value); f[id === 'se-min' ? 'min' : 'max'] = Number.isFinite(v) ? v : null; }
    else if (id === 'se-word') f.word = e.target.value;
    else return;
    clearTimeout(timer); timer = setTimeout(() => { keep(); shown = 60; drawBody(); const s = document.querySelector('#se-fold > summary .muted'); if (s) s.textContent = `· ${summary()} ✎`; }, 300);
  };
  app.onchange = e => { if (e.target.id === 'se-who') { f.who = e.target.value; keep(); shown = 60; drawTop(); drawBody(); } };
}
