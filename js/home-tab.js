// Accueil « Aujourd'hui » (#/home): what is worth a look today, from data already on the phone or published
// (listings and shops files, sellers file, my last session). No eBay call.
import { getState } from './store.js';
import { needsBackupReminder } from './backup.js';
import { loadAllCards } from './allcards.js';
import { app, setHeader, esc } from './ui.js';
import { listingDeals } from './listings-tab.js';
import { shopDeals } from './shops-tab.js';
import { loadSellers } from './sellers.js';
import { summarize, rank } from './seller-stats.js';
import { summary as sessionSummary, PRESETS, openSession } from './session-tab.js';
import { alertsReady, alertStatus } from './alerts.js';

const cad = v => v == null ? '—' : 'CA$' + (v < 100 ? v.toFixed(2) : Math.round(v));
const gap = d => d == null ? '' : `<span class="up">−${Math.abs(Math.round(d))} %</span>`;
let token = 0;

export function renderToday() {
  const t = ++token;
  setHeader('Aujourd’hui', false);
  const s = getState().settings;
  const backup = needsBackupReminder() ? '<div class="banner"><span>💾 Pense à sauvegarder ta collection</span><a class="btn-small" href="#/settings">Réglages</a></div>' : '';
  const last = s.sessionLast ? sessionSummary() : null;
  app.innerHTML = backup + `<div id="hm-alerts"></div>
    <section class="home-block" id="hm-ebay"><h2>🔥 Bonnes affaires eBay <a href="#/listings">Tout voir ›</a></h2><p class="muted small">Chargement…</p></section>
    <section class="home-block" id="hm-shops"><h2>🏪 En boutique sous la réf. <a href="#/shops">Tout voir ›</a></h2><p class="muted small">Chargement…</p></section>
    <section class="home-block" id="hm-sellers"><h2>⭐ Vendeurs à suivre <a href="#/sellers">Tout voir ›</a></h2><p class="muted small">Chargement…</p></section>
    <section class="home-block"><h2>🛒 Session shopping <a href="#/missing/session">Ouvrir ›</a></h2>
      ${last ? `<a class="home-line" href="#/missing/session"><span>Dernière session</span><span class="muted">${esc(last)}</span></a>` : ''}
      ${(s.shopSessions ?? []).slice(0, 3).map((p, i) => `<a class="home-line" href="#/missing/session" data-saved="${i}"><span>★ ${esc(p.name)}</span><span class="muted">›</span></a>`).join('')
        || PRESETS.map((p, i) => `<a class="home-line" href="#/missing/session" data-preset="${i}"><span>${esc(p.name)}</span><span class="muted">›</span></a>`).join('')}
    </section>`;
  // A saved or ready-made session: opened with its filters.
  app.onclick = e => {
    const a = e.target.closest('[data-preset],[data-saved]');
    if (!a) return;
    const p = a.dataset.preset != null ? PRESETS[Number(a.dataset.preset)] : (getState().settings.shopSessions ?? [])[Number(a.dataset.saved)];
    if (p) openSession(p.f);
  };
  const put = (id, html) => { const el = document.getElementById(id); if (el && t === token) el.querySelector('p')?.remove(), el.insertAdjacentHTML('beforeend', html); };
  const pass = msg => `<p class="muted small">${msg}</p>`;

  if (alertsReady() && navigator.onLine) alertStatus().then(st => {
    if (st.failed && t === token) document.getElementById('hm-alerts').innerHTML = `<div class="banner"><span>⚠️ ${st.failed} alerte${st.failed > 1 ? 's' : ''} non envoyée${st.failed > 1 ? 's' : ''} (24 h)</span><a class="btn-small" href="#/settings">Voir</a></div>`;
  }).catch(() => {});

  loadAllCards(d => {
    if (!d.complete || t !== token) return;
    listingDeals(d.byDex).then(({ status, deals, seen }) => {
      if (status === 'nopass' || status === 'bad') return put('hm-ebay', pass('Entre le mot de passe des annonces dans Réglages.'));
      const fresh = seen ? deals.filter(r => r.l.f > seen).length : 0;
      put('hm-ebay', deals.length ? (fresh ? `<p class="small">${fresh} nouvelle${fresh > 1 ? 's' : ''} depuis ta dernière visite</p>` : '')
        + deals.slice(0, 3).map(r => `<a class="home-line" href="https://www.ebay.ca/itm/${esc(r.l.id)}" target="_blank" rel="noopener">
          <span>${esc(r.card.name)} · ${esc(r.v?.label ?? '')}</span><span><b>${cad(r.total)}</b> ${gap(r.diff)}</span></a>`).join('')
        + (deals.length > 3 ? `<p class="muted small">+ ${deals.length - 3} autres</p>` : '')
        : pass('Aucune bonne affaire en ce moment.'));
    }).catch(() => put('hm-ebay', pass('Annonces indisponibles.')));
    shopDeals(d).then(list => put('hm-shops', list.length ? list.slice(0, 3).map(r => `<a class="home-line" href="${esc(r.shop.url)}/products/${esc(r.l.u)}" target="_blank" rel="noopener">
        <span>${esc(r.card?.name ?? '')} · ${esc(r.shop.name)}</span><span><b>${cad(r.l.p)}</b> ${gap(r.diff)}</span></a>`).join('')
        + (list.length > 3 ? `<p class="muted small">+ ${list.length - 3} autres</p>` : '')
      : pass('Rien sous la réf. dans tes boutiques en ce moment.'))).catch(() => put('hm-shops', pass('Boutiques indisponibles.')));
  });
  loadSellers().then(f => {
    if (f.status !== 'ok') return put('hm-sellers', pass(f.status === 'none' ? 'Pas encore de vendeurs repérés.' : 'Entre le mot de passe des annonces dans Réglages.'));
    const ids = new Set(Object.values(f.days ?? {}).flatMap(m => Object.keys(m)));
    const top = rank([...ids].map(id => summarize(f.days, id)).filter(Boolean)).slice(0, 3);
    put('hm-sellers', top.length ? top.map(x => `<a class="home-line" href="#/listings/@${encodeURIComponent(x.id)}">
      <span>${x.good ? '✅ ' : ''}${esc(x.id)}</span><span class="muted">${x.mo} manquante${x.mo > 1 ? 's' : ''} ≤ réf.</span></a>`).join('') : pass('Pas encore de vendeurs repérés.'));
  }).catch(() => put('hm-sellers', pass('Vendeurs indisponibles.')));
}
