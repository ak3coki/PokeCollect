// Vendeurs (#/sellers, under Annonces): eBay sellers who price at the market or under, from data/sellers.bin (numbers
// per seller and per day, built after each collection by tools/sellers.mjs, encrypted with the listings password).
// Favourites (settings.favSellers: in the backup, sent to my Worker for the "⭐ Vendeur favori" alert, off by default).
// A seller added by hand: its figures come from the "chez ce vendeur" search (my Worker, in the day's budget),
// on my cards only; kept on this phone only (numbers, no listing).
import { getState, updateSettings, isOwned } from './store.js';
import { visibleVersions } from './collection.js';
import { reference, loadRefStats } from './reference.js';
import { versionOf, versionHints } from './listing-match.js';
import { loadAllCards } from './allcards.js';
import { app, setHeader, esc } from './ui.js';
import { seal, unseal } from './seal.js';
import { sellerSearch, syncAlerts, alertsReady, resolveSeller } from './alerts.js';
import { getListingsPass } from './listings-tab.js';
import { summarize, rank, newAgg, addListing } from './seller-stats.js';
import { sellerNameQueries, ebaySellerUrl } from './links.js';
import { trackedPokemon } from './allcards.js';
import { getPokemon } from './data.js';

// eBay search of this seller's listings of my Pokémon ("(Bulbasaur,Charmander,…)" + _ssn), cut like the others.
function ebayLinks(id) {
  const qs = sellerNameQueries(trackedPokemon().map(d => getPokemon(d)?.name).filter(Boolean), getState().settings.ebayMaxLen ?? 100);
  return qs.map((q, i) => `<a class="buy-link" href="${esc(ebaySellerUrl(q, id))}" target="_blank" rel="noopener">Sur eBay${qs.length > 1 ? ` ${i + 1}/${qs.length}` : ''}</a>`).join('')
    + `<a class="buy-link" href="https://www.ebay.ca/usr/${encodeURIComponent(id)}" target="_blank" rel="noopener">Profil</a>`;
}
loadRefStats();

const MANUAL_KEY = 'pokecollect:seller-manual2'; // encrypted with the listings password (base64)
let manual = {};
const b64 = u8 => { let t = ''; for (const c of u8) t += String.fromCharCode(c); return btoa(t); };
const unb64 = t => Uint8Array.from(atob(t), c => c.charCodeAt(0));
async function loadManual(pass) {
  try { localStorage.removeItem('pokecollect:seller-manual'); } catch { /* older clear copy */ }
  const t = (() => { try { return localStorage.getItem(MANUAL_KEY); } catch { return null; } })();
  manual = t && pass ? await unseal(unb64(t), pass).catch(() => ({})) : {};
}
async function saveManual() {
  const pass = getListingsPass();
  if (pass) try { localStorage.setItem(MANUAL_KEY, b64(await seal(manual, pass))); } catch { /* private mode */ }
}
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
const pct = v => v == null ? '–' : Math.round(v) + ' %';

let file = null, loading = null, token = 0, busy = '', msg = '';
export const favSellers = () => getState().settings.favSellers ?? [];
export const isFavSeller = id => favSellers().includes(id);

export function loadSellers() {
  if (file) return Promise.resolve(file);
  loading ??= (async () => {
    const pass = getListingsPass();
    await loadManual(pass);
    const sealed = await fetch('data/sellers.bin', { cache: 'no-cache' }).then(r => r.ok ? r.arrayBuffer() : null).catch(() => null);
    if (!sealed) return { days: {}, status: 'none' };
    if (!pass) return { days: {}, status: 'nopass' };
    try { return { ...(await unseal(sealed, pass)), status: 'ok' }; } catch { return { days: {}, status: 'bad' }; }
  })().then(d => { file = d; loading = null; return d; });
  return loading;
}

function setFav(id, on) {
  const list = favSellers().filter(x => x !== id);
  updateSettings({ favSellers: on ? [id, ...list].slice(0, 50) : list });
  (alertsReady() ? syncAlerts() : Promise.resolve()).catch(() => {});
}

// All sellers of the file + manual ones, with their indicators.
function allStats() {
  const ids = new Set(Object.values(file?.days ?? {}).flatMap(m => Object.keys(m)));
  const out = new Map();
  for (const id of ids) { const s = summarize(file.days, id); if (s) out.set(id, s); }
  for (const [id, x] of Object.entries(manual)) if (!out.has(id)) {
    const s = summarize({ [x.at.slice(0, 10)]: { [id]: x.agg } }, id);
    if (s) out.set(id, { ...s, manual: x.at });
  }
  return out;
}

const TYPE_TXT = { reverse: 'reverses', holo: 'holos', normale: 'normales', '1st Edition': '1st Edition', autre: 'versions spéciales' };
function card(s) {
  const fav = isFavSeller(s.id);
  const lines = [
    `${s.n} annonce${s.n > 1 ? 's' : ''} Pokémon · ${s.s} reconnue${s.s > 1 ? 's' : ''} · <b>${s.m} de tes manquantes</b> (${s.mo} ≤ réf.)`,
    s.enough ? `Ratio médian <b>${s.median.toFixed(2)}</b> · ${pct(s.under)} sous la réf. · ${pct(s.under25)} à −25 % ou plus`
      : `<span class="muted">Pas assez de données (${s.r} réf. fiable${s.r > 1 ? 's' : ''}, 10 requises)</span>`,
    [s.top ? `Surtout ${esc(s.top.era)} ${esc(TYPE_TXT[s.top.type] ?? s.top.type)} (${pct(s.top.pct)})` : '',
      `achat immédiat ${pct(s.fixedPct)}`, s.offerPct ? `offres ${pct(s.offerPct)}` : ''].filter(Boolean).join(' · '),
    [`port médian ${s.ship != null ? s.ship + ' $' : '–'}`, s.fb != null ? `feedback ${s.fb} %${s.fs != null ? ` (${s.fs})` : ''}` : ''].filter(Boolean).join(' · '),
  ];
  return `<div class="li-row se-seller">
    <div><b>${esc(s.id)}</b> ${s.good ? '<span class="tag li-deal">✅ Bon vendeur</span>' : ''} ${s.manual ? '<span class="tag li-cond">ajouté à la main · tes cartes seulement</span>' : ''}</div>
    ${lines.map(l => `<div class="small">${l}</div>`).join('')}
    <div class="buy-links" style="margin-top:6px">
      <a class="buy-link primary" href="#/listings/@${encodeURIComponent(s.id)}">Mes manquantes chez lui</a>
      <button class="buy-link" data-fav="${esc(s.id)}">${fav ? '★ Favori' : '☆ Favori'}</button>
      <details class="more"><summary>⋯</summary><div>${ebayLinks(s.id)}</div></details>
    </div></div>`;
}

export function renderSellers() {
  const t = ++token;
  setHeader('Vendeurs eBay', false);
  app.innerHTML = '<div id="sl-body"><p class="empty">Chargement…</p></div>';
  loadSellers().then(() => { if (t === token) draw(); });
  bind();
}

function draw() {
  const body = document.getElementById('sl-body');
  if (!body) return;
  const st = getState().settings;
  const head = `    <label class="small"><input type="checkbox" id="sl-alert" ${st.favAlert ? 'checked' : ''}> Alerte « ⭐ Vendeur favori » : nouvelle annonce d’un favori sur une de mes manquantes, au prix de référence ou moins (sans son)</label>
    <form id="sl-add" class="filter-row"><input id="sl-id" type="text" placeholder="Lien d’une de ses annonces (Partager › Copier), profil ou identifiant" autocapitalize="off" autocorrect="off">
      <button class="btn-small" ${busy ? 'disabled' : ''}>${busy ? 'Recherche…' : 'Ajouter'}</button></form>${msg ? `<p class="small">${esc(msg)}</p>` : ''}${suggest.length ? `<p class="small">Vendeurs déjà repérés qui ressemblent : ${suggest.map(x => `<button class="buy-link" data-try="${esc(x)}">${esc(x)}</button>`).join(' ')}</p>` : ''}`;
  if (file.status === 'nopass') { body.innerHTML = head + '<p class="empty">Entre le mot de passe des annonces dans Réglages.</p>'; return; }
  if (file.status === 'bad') { body.innerHTML = head + '<p class="empty">Mot de passe des annonces incorrect.</p>'; return; }
  const stats = allStats(), favs = favSellers();
  const favHtml = favs.map(id => stats.get(id) ? card(stats.get(id)) : `<div class="li-row se-seller"><b>${esc(id)}</b> <span class="muted small">pas encore de chiffres (prochaine collecte, ou « Ajouter » pour les calculer)</span>
    <div class="buy-links"><button class="buy-link" data-fav="${esc(id)}">★ Favori</button><a class="buy-link" href="#/listings/@${encodeURIComponent(id)}">Mes manquantes chez lui</a>
    ${ebayLinks(id)}</div></div>`).join('');
  const ranked = rank([...stats.values()].filter(s => !favs.includes(s.id)));
  const upd = file.updated ? `Repérés dans les annonces collectées (Canada, 30 jours) · mis à jour ${new Date(file.updated).toLocaleString('fr-CA', { dateStyle: 'short', timeStyle: 'short' })}` : 'Aucun vendeur repéré pour l’instant (après la prochaine collecte).';
  body.innerHTML = head
    + (favs.length ? `<h2 class="col-group-head">⭐ Vendeurs favoris</h2>${favHtml}` : '')
    + `<h2 class="col-group-head">Classement</h2><p class="muted small">${esc(upd)}. Classés par nombre de tes manquantes au prix de référence ou moins.
       ✅ Bon vendeur : ratio médian ≤ 1,0, plus de 30 % sous la référence, au moins 5 de tes manquantes (10 réf. fiables au moins).</p>`
    + (ranked.length ? ranked.map(card).join('') : '<p class="empty">Aucun vendeur pour l’instant.</p>');
}

// Figures of a seller added by hand, from the "chez ce vendeur" search (my cards only).
// Sellers already spotted whose ID looks like what was typed ("PokeCanada" -> "pokecanada_ca"), no eBay call.
const squash = t => t.toLowerCase().replace(/[^a-z0-9]/g, '');
function lookAlikes(typed) {
  const q = squash(typed);
  if (q.length < 4) return [];
  const ids = new Set([...Object.values(file?.days ?? {}).flatMap(m => Object.keys(m)), ...Object.keys(manual)]);
  return [...ids].filter(id => { const x = squash(id); return x !== q && (x.includes(q) || q.includes(x)); }).slice(0, 5);
}
let suggest = [];

async function addManual(input) {
  busy = String(input); msg = ''; suggest = []; draw();
  let id = null;
  try {
    id = await resolveSeller(input);
    if (!id) throw new Error('Identifiant vide.');
    busy = id; draw();
    const d = await sellerSearch(id);
    const data = await new Promise(res => loadAllCards(x => { if (x.complete) res(x); }));
    const s = getState().settings, coefs = s.conditionCoefficients, rate = s.usdToCad, a = newAgg();
    for (const l of d.items) {
      const c = data.byDex[l.d]?.find(x => x.id === l.c);
      if (!c || l.q !== 'S' || l.g) continue;
      const versions = visibleVersions(c), { v, doubt } = versionOf(versionHints(l.t ?? ''), versions);
      const toCad = x => x == null ? null : l.cur === 'USD' ? x * rate : x;
      const total = toCad(l.p) + (toCad(l.s) ?? 0);
      const rf = v && !doubt ? reference(c, v, l.k ?? 'LP') : null;
      const ratio = rf && !rf.thin && rf.cad ? total / rf.cad : null;
      const mine = !!v && !doubt && !isOwned(c.id, v.key);
      addListing(a, { auction: !!l.a, offer: !!l.o, ship: toCad(l.s), ratio, mine, mineOk: mine && !l.a && rf?.cad != null && total <= rf.cad,
        era: c.era ?? null, type: v ? ({ normal: 'normale', holo: 'holo', reverse: 'reverse', firstEdition: '1st Edition' }[v.key] ?? 'autre') : null });
    }
    a.n = d.read ?? d.items.length;
    manual[id] = { at: new Date().toISOString(), agg: a }; await saveManual();
    if (!isFavSeller(id)) setFav(id, true);
    msg = `${id} : ${d.read ?? 0} annonces lues, ${a.s} de tes cartes.${d.warn ? ' ' + d.warn : ''}`;
  } catch (err) {
    msg = err.message;
    suggest = lookAlikes(id ?? String(input));
  }
  busy = ''; draw();
}

function bind() {
  app.onclick = e => {
    const g = e.target.closest('[data-try]');
    if (g) { if (!busy) addManual(g.dataset.try); return; }
    const b = e.target.closest('[data-fav]');
    if (b) { setFav(b.dataset.fav, !isFavSeller(b.dataset.fav)); draw(); }
  };
  app.onchange = e => { if (e.target.id === 'sl-alert') { updateSettings({ favAlert: e.target.checked }); (alertsReady() ? syncAlerts() : Promise.resolve()).catch(() => {}); } };
  app.onsubmit = e => {
    if (e.target.id !== 'sl-add') return;
    e.preventDefault();
    const v = document.getElementById('sl-id').value.trim();
    if (v && !busy) addManual(v);
  };
}
