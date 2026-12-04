// Annonces tab: eBay listings located in Canada for my missing cards (data/listings.bin, filled by
// tools/ebay.mjs, encrypted: decrypted here with the password typed once in Réglages, kept on this phone only).
// Listings read from eBay more than 6 hours ago are not shown (eBay API License). The version is picked here (the app knows my versions), never guessed:
// unclear -> "version à confirmer". Listings of versions I own are left out.
import { getState, getCardState, isOwned, updateSettings } from './store.js';
import { visibleVersions, tierOfVersion, priceUSD } from './collection.js';
import { signature, reverseTwin } from './bulba-parse.js';
import { loadAllCards } from './allcards.js';
import { getPokemon } from './data.js';
import { getSetNames } from './api.js';
import { app, setHeader, esc } from './ui.js';
import { openCardSheet } from './pokemon-page.js';
import { unseal } from './seal.js';

const SEEN_KEY = 'pokecollect:listings-seen', HIDDEN_KEY = 'pokecollect:listings-hidden';
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
const pokeName = id => getPokemon(id)?.name ?? '#' + id;
const cad = v => v == null ? '—' : 'CA$' + (v < 100 ? v.toFixed(2) : Math.round(v));

const PASS_KEY = 'pokecollect:ebay-pass';
export const getListingsPass = () => { try { return localStorage.getItem(PASS_KEY) || ''; } catch { return ''; } };
export function setListingsPass(p) { try { p ? localStorage.setItem(PASS_KEY, p) : localStorage.removeItem(PASS_KEY); } catch { /* private mode */ } file = null; }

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

// Version of a listing among the card's versions, never guessed: { v } when clear, { v: null } = à confirmer.
// Nothing special in the title = the base version (normal, or holo when the card only exists in holo).
// "Regular" / "Non-holo" = normal. Reverse only when "reverse" is said. A stamped or special version only when
// its name is in the title (data/version-aliases.json).
function versionOf(card, h, versions) {
  const has = k => versions.find(v => v.key === k);
  const sigOf = v => v.key.startsWith('b:') ? v.key.slice(2) : v.custom ? signature(v.label) : null;
  const stamps = h.filter(x => !['reverse', '1st', 'holo', 'normal'].includes(x));
  if (stamps.length) {
    const sig = [...stamps, ...(h.includes('reverse') ? ['reverse'] : [])].sort().join('+');
    const v = versions.find(x => sigOf(x) === sig) ?? versions.find(x => sigOf(x) && reverseTwin(sigOf(x)) === sig)
      ?? versions.find(x => sigOf(x) === stamps.sort().join('+'));
    return { v: v ?? null };
  }
  if (h.includes('1st')) return { v: has('firstEdition') ?? null };
  if (h.includes('reverse')) return { v: has('reverse') ?? null };
  if (h.includes('holo')) return { v: has('holo') ?? null };
  if (h.includes('normal')) return { v: has('normal') ?? null };
  return { v: has('normal') ?? has('holo') ?? null, base: true };
}

// Before 2026-12-04 (temporary, to count what the new rules change): nothing said = à confirmer.
function oldVersionOf(card, h, versions) {
  const has = k => versions.find(v => v.key === k);
  const stamps = h.filter(x => !['reverse', '1st', 'holo', 'normal'].includes(x));
  if (stamps.length || h.includes('1st') || h.includes('reverse')) return versionOf(card, h, versions);
  if (h.includes('holo')) return { v: has('holo') && !has('reverse') ? has('holo') : has('holo') && has('normal') ? has('holo') : null };
  return { v: versions.length === 1 ? versions[0] : null };
}
const shown = (card, v, versions) => v ? !isOwned(card.id, v.key) && versions.includes(v) : versions.some(x => !isOwned(card.id, x.key));
export function ruleChanges(byDex) {
  let changed = 0, gone = 0, added = 0;
  for (const l of file?.items ?? []) {
    const card = byDex[l.d]?.find(c => c.id === l.c);
    if (!card) continue;
    const versions = visibleVersions(card), h = l.h ?? [];
    const a = oldVersionOf(card, h, versions).v, b = versionOf(card, h, versions).v;
    const sa = shown(card, a, versions), sb = shown(card, b, versions);
    if (sa && !sb) gone++; else if (!sa && sb) added++; else if (sa && a !== b) changed++;
  }
  return { changed, gone, added };
}

const COND_NAMES = { NM: 'Near Mint', LP: 'Lightly Played', MP: 'Moderately Played', HP: 'Heavily Played', DMG: 'Damaged' };

// Listings worth showing, with the card, version, prices (CA$) and badges.
// Reference = TCGplayer price of that exact version x the condition's % (not said: counted as LP, to be safe).
// "Bonne affaire": buy-it-now only, clear version, raw card. Under 20 % of the reference: "Écart suspect".
function rows(byDex) {
  const s = getState().settings, rate = s.usdToCad, coefs = s.conditionCoefficients, hidden = new Set(read(HIDDEN_KEY, []));
  const out = [];
  for (const l of file?.items ?? []) {
    if (hidden.has(l.id) || (l.e && Date.parse(l.e) < Date.now())) continue;
    const card = byDex[l.d]?.find(c => c.id === l.c);
    if (!card || getCardState(card.id)?.hidden) continue;
    const versions = visibleVersions(card);
    const { v, base } = versionOf(card, l.h ?? [], versions);
    if (!shown(card, v, versions)) continue;
    const toCad = x => x == null ? null : l.cur === 'USD' ? x * rate : x;
    const total = toCad(l.p) + (toCad(l.s) ?? 0);
    const usd = v && !l.g ? priceUSD(card, v) : null;
    const tcg = usd == null ? null : usd * rate;
    const cond = l.k ?? 'LP', coef = coefs[cond] ?? 0.7;
    const ref = tcg == null ? null : tcg * coef;
    const diff = ref ? (total - ref) / ref * 100 : null;
    const max = getCardState(card.id)?.maxCAD;
    const cheap = !l.a && !!v && !l.g && ((diff != null && diff <= -s.dealPct) || (max != null && total <= max));
    const suspect = cheap && diff != null && diff <= -80;
    out.push({ l, card, v, base, total, tcg, ref, coef, cond, diff, deal: cheap && !suspect, suspect,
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
  });
}

const filters = { dex: 0, q: 'all', type: 'all', grade: 'all', cond: 'all', tier: 'all', max: null, sort: 'new' };
let lastCardId = null;
let data = null, setNames = {}, list = [], seenAtOpen = null, token = 0, timer = null, filtersOpen = false, toggleBound = false;

export function renderListings(cardId) {
  const t = ++token;
  setHeader('Annonces', !!cardId);
  app.innerHTML = '<div id="li-top"></div><div id="li-body"><p class="empty">Chargement des annonces…</p></div>';
  clearInterval(timer);
  timer = setInterval(() => { if (t !== token || !document.getElementById('li-body')) clearInterval(timer); else tick(); }, 30000);
  getSetNames().then(n => { setNames = n; if (t === token && data) draw(cardId); }).catch(() => {});
  loadListings().then(() => {
    if (t !== token) return;
    seenAtOpen = read(SEEN_KEY, '');
    const newest = (file.items ?? []).reduce((m, x) => x.f > m ? x.f : m, '');
    write(SEEN_KEY, newest || new Date(0).toISOString());
    const badge = document.getElementById('listings-badge'); if (badge) badge.hidden = true;
    loadAllCards(d => { if (t !== token) return; data = d; draw(cardId); });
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

function draw(cardId) {
  const top = document.getElementById('li-top'), body = document.getElementById('li-body');
  if (!top || !body) return;
  lastCardId = cardId;
  const all = rows(data.byDex);
  const soon = getState().settings.soonHours;
  const dexes = [...new Set(all.map(r => r.l.d))].sort((a, b) => a - b);
  const seg = (name, options) => `<div class="seg wide-seg">${options.map(([v, l]) =>
    `<button data-${name}="${v}" class="${String(filters[name]) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const upd = file.status === 'nopass' ? 'Annonces verrouillées : entre leur mot de passe dans Réglages → Annonces eBay.'
    : file.status === 'bad' ? 'Mot de passe des annonces incorrect : corrige-le dans Réglages → Annonces eBay.'
    : file.updated ? `Annonces mises à jour ${ago(file.updated)}` : 'Pas encore d’annonces : la collecte eBay n’a pas encore tourné.';
  const card = cardId && all.find(r => r.card.id === cardId)?.card;
  const active = ['dex', 'q', 'type', 'grade', 'cond', 'tier'].filter(k => filters[k] && filters[k] !== 'all').length + (filters.max != null ? 1 : 0);
  const ch = !cardId && file.status === 'ok' && data.complete ? ruleChanges(data.byDex) : null;
  top.innerHTML = `<p class="muted small">${esc(upd)} · eBay, objets situés au Canada.</p>
    ${ch ? `<p class="muted small">Nouvelles règles de version (info temporaire) : ${ch.changed} annonce(s) changent de version, ${ch.gone} disparaissent, ${ch.added} apparaissent.</p>` : ''}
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
    <div class="filter-row">${seg('sort', [['new', 'Nouveautés'], ['deal', 'Affaires'], ['price', 'Prix'], ['end', 'Fin']])}</div>`}`;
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
  }[cardId ? 'price' : filters.type === 'soon' ? 'end' : filters.sort];
  list.sort(by);
  if (!list.length) { body.innerHTML = `<p class="empty">${all.length ? 'Aucune annonce avec ces filtres.' : 'Aucune annonce pour tes cartes manquantes pour l’instant.'}</p>`; return; }
  body.innerHTML = `<p class="muted small">${list.length} annonce${list.length > 1 ? 's' : ''}${data.complete ? '' : ' · chargement des cartes…'}</p>
    <div class="li-list">${list.map((r, i) => row(r, i)).join('')}</div>`;
}

// "Affaires" sort: good deals first (biggest gap), then other comparable buy-it-now listings; auctions,
// "à confirmer", graded and suspect gaps last.
const dealKey = r => r.suspect ? 1e6 : !r.l.a && r.v && !r.l.g && r.diff != null ? r.diff : Infinity;

function row(r, i) {
  const { l, card } = r, isNew = seenAtOpen && l.f > seenAtOpen;
  const pct = Math.round(r.coef * 100);
  const badges = [
    l.q === 'S' ? '<span class="tag li-sure">Sûr</span>' : '<span class="tag li-prob">Probable</span>',
    isNew ? '<span class="tag li-new">Nouveau</span>' : '',
    r.deal ? '<span class="tag li-deal">Bonne affaire</span>' : '',
    r.suspect ? '<span class="tag li-suspect">Écart suspect, à vérifier</span>' : '',
    l.g ? `<span class="tag li-graded">Gradée ${esc(l.g === 'Gradée' ? '' : l.g)}</span>`
      : l.k ? `<span class="tag li-cond">${l.k} · ${l.ks === 'a' ? 'API' : 'titre'}</span>` : '<span class="tag li-cond li-unk">État non précisé</span>',
  ].join('');
  const diff = r.diff == null || l.a ? '' : ` <span class="${r.diff <= 0 ? 'up' : 'down'}">${r.diff > 0 ? '+' : ''}${Math.round(r.diff)} %</span>`;
  const ref = l.g ? '<span class="muted">Gradée : pas comparée au prix raw</span>'
    : !r.v ? '<span class="muted">Version à confirmer : pas de comparaison</span>'
    : r.tcg == null ? '<span class="muted">Pas de prix TCGplayer</span>'
    : `${l.a ? 'Repère ' : ''}TCGplayer ${cad(r.tcg)} × ${pct} % (${l.k ? r.cond : 'LP par prudence'}) = <b>${cad(r.ref)}</b>${diff}`;
  const price = l.a ? `Mise actuelle <b>${cad(r.total)}</b>` : `<b>${cad(r.total)}</b>`;
  const bids = l.a ? [l.b != null ? `${l.b} enchère${l.b > 1 ? 's' : ''}` : '', l.bt ? `mise vue ${ago(l.bt)}` : ''].filter(Boolean).join(' · ') : '';
  return `<div class="li-row">
    <a class="li-main" href="https://www.ebay.ca/itm/${esc(l.id)}" target="_blank" rel="noopener">
      ${l.i ? `<img class="li-img" src="${esc(l.i.includes('/') ? l.i : `https://i.ebayimg.com/images/g/${l.i}/s-l225.jpg`)}" alt="" loading="lazy">` : '<div class="li-img"></div>'}
      <div class="li-info">
        <div class="li-card">${esc(card.name)} <span class="muted">· ${esc(setNames[card.setId] ?? card.setId)} #${esc(card.localId)}</span></div>
        <div class="li-v">${r.v ? esc(r.v.label) + (r.base ? ' <small class="muted">(rien de spécial dans le titre)</small>' : '') : '<i>version à confirmer</i>'}</div>
        <div class="li-title muted small">${esc(l.t)}</div>
        <div class="li-badges">${badges}</div>
        <div class="li-prices">${price}${l.s == null ? ' <small class="muted">+ livraison ?</small>' : l.s ? ` <small class="muted">(dont ${cad(l.s)} livraison)</small>` : ' <small class="muted">livraison gratuite</small>'}</div>
        <div class="li-ref small">${ref}</div>
        <div class="li-meta small">${l.a ? `<span data-end="${esc(l.e)}">⏱ ${left(l.e)}</span> · Enchère${bids ? ' · ' + bids : ''}` : 'Achat immédiat'}</div>
      </div>
    </a>
    <div class="li-actions"><button class="btn-small" data-card="${i}">Fiche</button><button class="btn-small" data-hide="${esc(l.id)}">Masquer cette annonce</button></div>
  </div>`;
}

function bind(cardId) {
  app.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.hide) {
      write(HIDDEN_KEY, [...new Set([...read(HIDDEN_KEY, []), b.dataset.hide])].slice(-2000));
      draw(cardId); return;
    }
    if (b.dataset.card) { openCardSheet(list[Number(b.dataset.card)].card, () => draw(cardId)); return; }
    for (const k of ['q', 'type', 'grade', 'cond', 'tier', 'sort']) if (b.dataset[k] != null) { filters[k] = b.dataset[k]; draw(cardId); return; }
  };
  if (!toggleBound) { toggleBound = true; app.addEventListener('toggle', e => { if (e.target.classList?.contains('li-filters')) filtersOpen = e.target.open; }, true); }
  app.onchange = e => {
    if (e.target.id === 'li-dex') { filters.dex = Number(e.target.value); draw(cardId); }
    if (e.target.id === 'li-soon') { const v = parseFloat(e.target.value); if (v > 0) updateSettings({ soonHours: v }); draw(cardId); }
    if (e.target.id === 'li-max') { const v = parseFloat(e.target.value); filters.max = Number.isFinite(v) ? v : null; draw(cardId); }
  };
}
