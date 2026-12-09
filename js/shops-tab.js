// "Boutiques" (under Annonces): cards in stock in Canadian online shops (data/shops.bin, read every night by
// tools/shops.mjs, encrypted with the listings password), compared with the same reference as the card sheet
// (eBay sales, else TCGplayer 30-day median, prudent reference when "peu de données"), on the delivered price
// (price + the shop's shipping, 0 when picked up in store). Badge "prix pas à jour": same price for 60 days or more
// while TCGplayer rose 30 % or more. #/shops = list, #/shops/manage = my shop list (on/off, shipping, pick-up, add).
import { getState, getCardState, isOwned, updateSettings, stateRev } from './store.js';
import { visibleVersions } from './collection.js';
import { reference, statsRef, refStatsReady, loadRefStats } from './reference.js';
import { auctionSalesReady } from './auction-sales.js';
import { versionOf, assess } from './listing-match.js';
import { loadAllCards } from './allcards.js';
import { getSetNames } from './api.js';
import { app, setHeader, esc } from './ui.js';
import { unseal } from './seal.js';
import { shopList, delivered, parseShopUrl, DEFAULT_SHOPS, SHIP_DEFAULT } from './shops-list.js';
import { autoSync } from './alerts.js';
import { openCardSheet } from './pokemon-page.js';
loadRefStats();

const cad = v => v == null ? '—' : 'CA$' + (v < 100 ? v.toFixed(2) : Math.round(v));
const PASS_KEY = 'pokecollect:ebay-pass';
let file = null, loading = null, data = null, setNames = {}, token = 0, shown = [];
const filters = { scope: 'missing', gap: 30, shop: '' };

function loadShops() {
  if (file) return Promise.resolve(file);
  loading ??= (async () => {
    let pass = ''; try { pass = localStorage.getItem(PASS_KEY) || ''; } catch { /* private mode */ }
    const sealed = await fetch(new URL('../data/shops.bin', import.meta.url), { cache: 'no-cache' }).then(r => r.ok ? r.arrayBuffer() : null).catch(() => null);
    if (!sealed) return { items: [], status: 'none' };
    if (!pass) return { items: [], status: 'nopass' };
    try { return { ...(await unseal(sealed, pass)), status: 'ok' }; } catch { return { items: [], status: 'bad' }; }
  })().then(d => { file = d; loading = null; return d; });
  return loading;
}

const shops = () => shopList(getState().settings.shops ?? []);
const days = n => Math.floor(Date.now() / 864e5) - n;
// « lu il y a 3 h » from the time the shop was read.
const ago = iso => { if (!iso) return ''; const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 6e4)); return m < 60 ? 'lu il y a ' + m + ' min' : m < 2880 ? 'lu il y a ' + Math.round(m / 60) + ' h' : 'lu il y a ' + Math.round(m / 1440) + ' j'; };

// Offers with card, version, delivered price, reference, gap.
let memo = null;
function rows() {
  const key = [stateRev(), refStatsReady(), auctionSalesReady(), data?.complete, file?.updated].join('|');
  if (memo?.key === key) return memo.out;
  const s = getState().settings, coefs = s.conditionCoefficients, byId = new Map(shops().map(x => [x.id, x]));
  const cardById = new Map(); for (const list of Object.values(data?.byDex ?? {})) for (const c of list) cardById.set(c.id, c);
  const out = [];
  for (const l of file?.items ?? []) {
    const shop = byId.get(l.s);
    if (!shop || !shop.on) continue;
    const dl = delivered(l.p, shop, s.shopShip ?? SHIP_DEFAULT), cond = l.k ?? 'LP';
    let card = null, v = null, versions = null, rf = null, missing = false, mine = false, doubt = null;
    if (l.c) {
      card = cardById.get(l.c);
      if (!card || getCardState(card.id)?.hidden) continue;
      versions = visibleVersions(card);
      const vr = versionOf(l.h ?? [], versions); v = vr.v; doubt = vr.doubt ?? null;
      mine = true;
      missing = v ? !isOwned(card.id, v.key) : versions.some(x => !isOwned(card.id, x.key));
      rf = v ? reference(card, v, cond) : null;
    } else if (l.rv) rf = statsRef([l.rv[1], l.rv[2], l.rv[3]], l.rv[0] / 100, cond);
    const tcg = rf ? rf.cad / (coefs[cond] ?? 0.7) : null;
    const a = assess({ total: dl.total, tcg, cond: l.k, coefs, dealPct: s.dealPct, auction: false, graded: false, versionKnown: !!rf, maxCAD: card ? getCardState(card.id)?.maxCAD : null });
    // « Bonne affaire »: same levels as the alerts: delivered price (prudent shipping when unknown) at least alertPct %
    // under the reference and at least alertMin CA$ under it.
    const deal = !a.suspect && a.diff != null && a.diff <= -(s.alertPct ?? 25) && a.ref - dl.total >= (s.alertMin ?? 20);
    out.push({ l, shop, dl, card, v, rf, missing, mine, ...a, deal, doubt });
  }
  memo = { key, out };
  return out;
}

// Session shopping: in-stock shop offers of one card version (or version unclear), cheapest delivered first.
export async function cardShopOffers(card, v, allCards) {
  await loadShops();
  if (!data) data = allCards;
  return rows().filter(r => r.card?.id === card.id && (!r.v || r.v.key === v.key))
    .sort((a, b) => a.dl.total - b.dl.total);
}
// Session shopping: every offer of my tracked cards with a sure version, by "cardId|versionKey".
export async function shopOffersByVersion(allCards) {
  await loadShops();
  if (!data) data = allCards;
  const out = new Map();
  for (const r of rows()) {
    if (!r.card || !r.v) continue;
    const k = r.card.id + '|' + r.v.key;
    (out.get(k) ?? out.set(k, []).get(k)).push(r);
  }
  return out;
}

// Accueil: shop offers of my missing versions marked « Bonne affaire », biggest gap first.
export async function shopDeals(allCards) {
  await loadShops();
  if (!data) data = allCards;
  return rows().filter(r => r.deal && r.missing).sort((a, b) => a.diff - b.diff);
}

export function renderShops(arg) {
  const t = ++token;
  if (arg === 'manage') { renderManage(); return; }
  setHeader('Boutiques', false);
  app.innerHTML = '<div id="sh-top"></div><div id="sh-body"><p class="empty">Chargement des boutiques…</p></div>';
  getSetNames().then(n => { setNames = n; if (t === token && data) draw(); }).catch(() => {});
  loadShops().then(() => {
    if (t !== token) return;
    if (file.status !== 'ok') { draw(); return; }
    loadAllCards(d => { if (t !== token) return; data = d; draw(); });
  });
  app.onclick = e => {
    const c = e.target.closest('button[data-card]');
    if (c) { const r = shown.find(x => x.card?.id === c.dataset.card); if (r) openCardSheet(r.card, () => draw()); return; }
    const b = e.target.closest('button[data-f]');
    if (b) { filters[b.dataset.f] = b.dataset.f === 'gap' ? Number(b.dataset.v) : b.dataset.v; draw(); }
  };
  app.onchange = e => { if (e.target.id === 'sh-shop') { filters.shop = e.target.value; draw(); } };
}

function draw() {
  const top = document.getElementById('sh-top'), body = document.getElementById('sh-body');
  if (!top || !body) return;
  const seg = (f, opts) => `<div class="seg">${opts.map(([v, label]) => `<button class="${String(filters[f]) === String(v) ? 'on' : ''}" data-f="${f}" data-v="${v}">${label}</button>`).join('')}</div>`;
  const list0 = shops().filter(s => s.on);
  top.innerHTML = `<div class="filter-row"><a class="btn-small" href="#/shops/manage">⚙︎ Gérer les boutiques</a></div>
    <p class="muted small">${file?.updated ? `Lu le ${new Date(file.updated).toLocaleDateString('fr-CA')} · ` : ''}${list0.length} boutiques en ligne au Canada · prix livré (port compris, 0 $ en retrait). Aucun achat automatique.</p>
    <div class="filter-row">${seg('scope', [['missing', 'Mes manquantes'], ['lists', 'Mes listes'], ['all', 'Toutes ≥ 5 $']])}</div>
    <div class="filter-row"><span class="small">Écart min.</span>${seg('gap', [[0, 'Tout'], [20, '−20 %'], [30, '−30 %'], [50, '−50 %']])}
      <select id="sh-shop"><option value="">Toutes les boutiques</option>${list0.map(s => `<option value="${esc(s.id)}"${filters.shop === s.id ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>`;
  if (!file) return;
  if (file.status === 'nopass') { body.innerHTML = '<p class="empty">Entre le mot de passe des annonces dans Réglages pour voir les boutiques.</p>'; return; }
  if (file.status === 'bad') { body.innerHTML = '<p class="empty">Mot de passe des annonces incorrect (Réglages).</p>'; return; }
  if (file.status === 'none') { body.innerHTML = '<p class="empty">Pas encore de données : la première lecture des boutiques se fait cette nuit.</p>'; return; }
  if (!data) return;
  const all = rows();
  const list = all.filter(r => (filters.scope === 'missing' ? r.missing : filters.scope === 'lists' ? r.mine : true)
    && (!filters.shop || r.l.s === filters.shop) && (filters.gap === 0 || (r.diff != null && r.diff <= -filters.gap)))
    .sort((a, b) => (a.diff ?? 1e9) - (b.diff ?? 1e9));
  if (!list.length) { body.innerHTML = `<p class="empty">${all.length ? 'Aucune offre avec ces filtres.' : 'Aucune offre reconnue pour l’instant.'}</p>`; return; }
  body.innerHTML = `<p class="muted small">${list.length} offre${list.length > 1 ? 's' : ''}${list.length > 300 ? ' (300 premières)' : ''}${data.complete ? '' : ' · chargement des cartes…'}</p>
    <div class="li-list">${list.slice(0, 300).map(row).join('')}</div>`;
  shown = list.slice(0, 300);
}

function row(r) {
  const { l, shop, dl, card, v, rf } = r;
  const name = card ? `${esc(card.name)} <span class="muted">· ${esc(setNames[card.setId] ?? card.setId)} #${esc(card.localId)}</span>` : `${esc(l.n)} <span class="muted">· ${esc(l.sn)} #${esc(l.no)}</span>`;
  const ver = card ? (v ? esc(v.label) : `<i>version à confirmer${r.doubt ? ' (' + esc(r.doubt) + ')' : ''}</i>`) : esc(l.sub);
  const img = l.i ?? l.im ?? null;
  const since = days(l.d);
  const badges = [
    r.missing ? '<span class="tag li-new">Manquante</span>' : '',
    r.deal ? '<span class="tag li-deal">Bonne affaire</span>' : '',
    r.suspect ? '<span class="tag li-suspect">⚠️ Trop beau : vérifier la version et les photos</span>' : '',
    l.up != null ? `<span class="tag li-stale">Prix pas à jour · TCGplayer +${l.up} % depuis ${since} j</span>` : '',
    rf?.thin ? '<span class="tag li-suspect">Peu de données</span>' : '',
    shop.pickOn && shop.pick ? `<span class="tag li-graded">Retrait ${esc(shop.pick)}</span>` : '',
    l.k ? `<span class="tag li-cond">${l.k}</span>` : '<span class="tag li-cond li-unk">État non précisé</span>',
  ].join('');
  const diff = r.diff == null ? '' : ` <span class="${r.diff <= 0 ? 'up' : 'down'}">${r.diff > 0 ? '+' : ''}${Math.round(r.diff)} %</span>`;
  const ref = !rf ? '<span class="muted">Pas de référence (version à confirmer ou sans prix)</span>'
    : `Référence ${l.k ?? 'LP par prudence'} <b>${cad(r.ref)}</b>${diff}<br><span class="muted small">${esc(rf.src)}</span>`;
  const ship = shop.pickOn && shop.pick ? ' <small class="muted">retrait en magasin</small>' : dl.est ? ` <small class="muted">(dont ${cad(dl.ship)} de port estimé)</small>`
    : dl.ship ? ` <small class="muted">(dont ${cad(dl.ship)} de port)</small>` : ' <small class="muted">port gratuit</small>';
  return `<div class="li-row"><a class="li-main" href="${esc(shop.url)}/products/${esc(l.u)}" target="_blank" rel="noopener">
    ${img ? `<img class="li-img" src="${esc(img)}" alt="" loading="lazy">` : '<div class="li-img"></div>'}
    <div class="li-info"><div class="li-card">${name}</div><div class="li-v">${ver}</div>
      <div class="li-title muted small">${esc(l.t)}</div><div class="li-badges">${badges}</div>
      <div class="li-prices"><b>${cad(dl.total)}</b>${ship}</div>
      <div class="li-ref small">${ref}</div>
      <div class="li-meta small">🏪 ${esc(shop.name)} · ${l.nw ? 'nouveau' : since > 0 ? 'prix inchangé depuis ' + since + ' j' : 'prix changé aujourd’hui'}${l.at ? ' · ' + ago(l.at) : ''}</div></div></a>
    <div class="li-actions"><a class="btn-small primary" href="${esc(shop.url)}/products/${esc(l.u)}" target="_blank" rel="noopener">Voir en boutique</a>${card ? `<button class="btn-small" data-card="${esc(card.id)}">Fiche</button>` : ''}</div></div>`;
}

// ---- my shop list ----
function renderManage() {
  setHeader('Gérer les boutiques', true);
  const list = shops();
  app.innerHTML = `<p class="muted small">Lues chaque nuit (catalogue public Shopify, lentement). Les changements comptent dès la prochaine lecture.
    Port : prix d’envoi d’une commande de cartes à l’unité ; gratuit dès : seuil de livraison gratuite (vide = inconnu).</p>
    <div class="card filter-row small"><label>Port estimé quand il est inconnu CA$ <input id="sh-shipdef" type="number" step="0.5" min="0" max="100" inputmode="decimal" value="${getState().settings.shopShip ?? SHIP_DEFAULT}" style="width:5em"></label></div>
    <div class="sh-manage">${list.map(s => `<div class="card sh-shop" data-id="${esc(s.id)}">
      <div class="filter-row"><label><input type="checkbox" data-k="on"${s.on ? ' checked' : ''}> <b>${esc(s.name)}</b></label>
        <a class="small" href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.url.replace('https://', ''))}</a>
        ${s.added ? '<button class="btn-small" data-del="1">Retirer</button>' : ''}</div>
      ${s.off ? `<p class="muted small">Désactivée par défaut : ${esc(s.off)}</p>` : ''}
      <div class="filter-row small"><label>Port CA$ <input type="number" step="0.01" min="0" inputmode="decimal" data-k="ship" value="${s.ship ?? ''}" style="width:5em"></label>
        <label>Gratuit dès CA$ <input type="number" step="1" min="0" inputmode="decimal" data-k="free" value="${s.free ?? ''}" style="width:5em"></label></div>
      <div class="filter-row small"><label><input type="checkbox" data-k="pickOn"${s.pickOn ? ' checked' : ''}> Retrait en magasin</label>
        <input type="text" data-k="pick" placeholder="ville" value="${esc(s.pick ?? '')}" style="width:8em"></div>
    </div>`).join('')}</div>
    <form id="sh-add" class="card"><b>Ajouter une boutique (Shopify)</b>
      <input id="sh-add-url" type="url" placeholder="https://boutique.ca/collections/pokemon-singles" autocapitalize="off">
      <input id="sh-add-name" type="text" placeholder="Nom">
      <button class="btn-small" type="submit">Ajouter</button>
      <p class="muted small">Adresse de la boutique, ou directement de sa collection de cartes Pokémon à l’unité.</p></form>
    <p id="sh-msg" class="small"></p>`;
  const save = changes => {
    updateSettings({ shops: changes });
    autoSync?.().catch(() => {});
    const m = document.getElementById('sh-msg'); if (m) m.textContent = '✓ Enregistré (envoyé à la lecture de cette nuit).';
  };
  // Only what differs from the defaults is kept.
  const current = () => {
    const out = [];
    for (const el of app.querySelectorAll('.sh-shop')) {
      const id = el.dataset.id, d = DEFAULT_SHOPS.find(x => x.id === id), prev = (getState().settings.shops ?? []).find(x => x.id === id) ?? {};
      const val = k => el.querySelector(`[data-k="${k}"]`);
      const num = k => { const x = parseFloat(val(k).value); return x >= 0 ? x : null; };
      const o = { id, on: val('on').checked, ship: num('ship'), free: num('free'), pickOn: val('pickOn').checked, pick: val('pick').value.trim() || null };
      const c = d ? Object.fromEntries(Object.entries(o).filter(([k, v]) => k === 'id' || v !== ({ pickOn: false, ship: null, free: null, pick: null, ...d, on: !d.off })[k])) : { ...prev, ...o };
      for (const k of ['ship', 'free', 'pick']) if (c[k] === null) delete c[k]; // empty = the default
      if (Object.keys(c).length > 1 || !d) out.push(c);
    }
    return out;
  };
  app.onchange = e => {
    if (e.target.id === 'sh-shipdef') { const x = parseFloat(e.target.value); if (x >= 0 && x <= 100) { updateSettings({ shopShip: x }); autoSync?.().catch(() => {}); const m = document.getElementById('sh-msg'); if (m) m.textContent = '✓ Enregistré.'; } return; }
    if (e.target.closest('.sh-shop')) save(current());
  };
  app.onclick = e => {
    const b = e.target.closest('button[data-del]');
    if (b) { b.closest('.sh-shop').remove(); save(current()); renderManage(); }
  };
  app.onsubmit = e => {
    if (e.target.id !== 'sh-add') return;
    e.preventDefault();
    const p = parseShopUrl(document.getElementById('sh-add-url').value);
    const m = document.getElementById('sh-msg');
    if (!p) { m.textContent = '✗ Adresse invalide.'; return; }
    if (shops().some(s => s.url === p.url)) { m.textContent = '✗ Déjà dans la liste.'; return; }
    const name = document.getElementById('sh-add-name').value.trim() || p.url.replace('https://', '');
    const id = p.url.replace('https://', '').replace(/^www\./, '').replace(/[^\w]+/g, '-').slice(0, 40);
    save([...current(), { id, name: name.slice(0, 60), url: p.url, coll: p.coll, on: true, added: true }]);
    renderManage();
  };
}
