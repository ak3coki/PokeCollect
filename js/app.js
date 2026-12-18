import { getState, getList, createList, updateList, deleteList, addToList, removeFromList, updateSettings } from './store.js';
import { getEntries, progress, masterStats, valueStats, FAMILIES } from './collection.js';
import { renderDex } from './dex-page.js';
import {
  downloadExport, canShareFile, shareExport, readBackup, applyBackup, summarize,
  needsBackupReminder, ownedSummary, requestPersistence, isPersisted,
} from './backup.js';
import { loadData, getPokemon, allPokemon, evolutionLine } from './data.js';
import { app, setHeader, esc, artwork, money } from './ui.js';
import { renderPokemon, masterLines, valueLine, condLabel } from './pokemon-page.js';
import { renderReview } from './review-page.js';
import { renderValue, valueSummary, changeText } from './value-page.js';
import { listMembers } from './allcards.js';
import { renderCollection } from './collection-tab.js';
import { renderMissing } from './missing-tab.js';
import { renderSession } from './session-tab.js';
import { renderSellers } from './sellers.js';
import { renderToday } from './home-tab.js';
import { renderMarket } from './market-tab.js';
import './auction-sales.js';
import { renderShops } from './shops-tab.js';
import { renderListings, updateBadge, getListingsPass, setListingsPass, loadListings } from './listings-tab.js';
import { backupPass, setBackupPass, lastCloudBackup, cloudReady, backupNow, listBackups, fetchBackup, startAutoBackup, backupGuard, biggerRemote } from './cloud-backup.js';
import { alertUrl, alertCode, setAlertUrl, setAlertCode, alertsReady, alertStatus, alertTest, alertBlocked, syncAlerts, lastSync, autoSync } from './alerts.js';
const hourOptions = sel => Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${h === sel ? 'selected' : ''}>${h} h</option>`).join('');

const backBtn = document.getElementById('back');
const pokeName = id => getPokemon(id)?.name ?? '#' + id;


const tile = id => `
  <a class="poke-tile" href="#/pokemon/${id}" data-dex="${id}">
    <img src="${artwork(id)}" alt="" loading="lazy">
    <div class="name">${esc(pokeName(id))}</div>
    <div class="mini-prog"><span>…</span><div class="bar mini"><div></div></div></div>
    <div class="mini-val"></div>
  </a>`;

// ---------- Home ----------
const entriesCache = new Map(); // dexId -> cards with versions (for progress)

function renderHome() {
  setHeader('Mes listes', false);
  const { lists } = getState();
  const banner = needsBackupReminder() ? `
    <div class="banner">
      <span>💾 Pense à sauvegarder ta collection</span>
      <button class="btn-small" id="banner-export">Exporter</button>
    </div>` : '';
  app.innerHTML = banner + '<div class="list-card" id="home-value"><p class="muted small">Calcul de la valeur…</p></div>' + lists.map(list => {
    const members = listMembers(list);
    return `
    <section class="list-card" data-list="${list.id}">
      <div class="list-head">
        <h2>${esc(list.name)}</h2>
        <a class="btn-small" href="#/list/${list.id}">Modifier</a>
      </div>
      ${members.length ? `
        <div class="list-prog"><span class="muted small">Calcul de la progression…</span><div class="bar"><div></div></div></div>
        <div class="list-value"></div>
        <div class="list-master"></div>
        <div class="poke-grid">${members.map(tile).join('')}</div>`
        : '<p class="muted">Liste vide. Appuie sur « Modifier » pour ajouter des Pokémon.</p>'}
    </section>`;
  }).join('') + '<button class="btn-primary" id="new-list">+ Nouvelle liste</button>';

  document.getElementById('new-list').onclick = () => {
    const name = prompt('Nom de la nouvelle liste ?', 'Favoris');
    if (name === null) return;
    location.hash = `#/list/${createList(name).id}`;
  };
  const be = document.getElementById('banner-export');
  if (be) be.onclick = async () => {
    if (!(canShareFile() && await shareExport())) downloadExport();
    renderHome();
  };
  updateHomeProgress();
  loadHomeEntries(lists);
}

// Loads card lists of all Pokémon on the home page (cached), 3 at a time.
async function loadHomeEntries(lists) {
  const todo = [...new Set(lists.flatMap(listMembers))].filter(id => !entriesCache.has(id));
  const worker = async () => {
    while (todo.length) {
      const id = todo.shift();
      try {
        entriesCache.set(id, await getEntries(id, up => { entriesCache.set(id, up); updateHomeProgress(); }));
      } catch { /* offline: leave "…" */ }
      updateHomeProgress();
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

function setBar(el, { owned, total, pct }) {
  el.querySelector('span').textContent = `${owned}/${total}`;
  el.querySelector('.bar > div').style.width = pct + '%';
}

function updateHomeProgress() {
  if (location.hash !== '#/lists') return;
  app.querySelectorAll('.poke-tile[data-dex]').forEach(t => {
    const cards = entriesCache.get(Number(t.dataset.dex));
    if (!cards) return;
    setBar(t.querySelector('.mini-prog'), progress(cards));
    const v = valueStats(cards);
    t.querySelector('.mini-val').textContent = v.owned ? money(v.real) : '';
  });
  for (const list of getState().lists) {
    const el = app.querySelector(`[data-list="${list.id}"] .list-prog`);
    if (!el) continue;
    const members = listMembers(list);
    const loaded = members.filter(id => entriesCache.has(id));
    const p = progress(loaded.flatMap(id => entriesCache.get(id)));
    const mode = getState().settings.progressMode === 'version' ? 'versions' : 'cartes';
    el.querySelector('span').innerHTML = `<b>${p.owned}</b> / ${p.total} ${mode} · ${p.pct}%`
      + (loaded.length < members.length ? ` <span class="muted">(chargement ${loaded.length}/${members.length})</span>` : '');
    el.querySelector('.bar > div').style.width = p.pct + '%';
    const m = app.querySelector(`[data-list="${list.id}"] .list-master`);
    if (m && loaded.length) m.innerHTML = masterLines(masterStats(loaded.flatMap(id => entriesCache.get(id))));
    const val = app.querySelector(`[data-list="${list.id}"] .list-value`);
    if (val && loaded.length) val.innerHTML = valueLine(valueStats(loaded.flatMap(id => entriesCache.get(id))));
  }
  // Whole collection (Pokémon of all lists, each card once).
  const all = [...new Set(getState().lists.flatMap(listMembers))], ready = all.filter(id => entriesCache.has(id));
  const hv = document.getElementById('home-value');
  if (hv && ready.length) {
    const v = valueStats(ready.flatMap(id => entriesCache.get(id)));
    hv.innerHTML = `<h2>Valeur de ma collection</h2>${valueLine(v) || '<p class="muted small">Aucune version cochée.</p>'}
      <p class="small" id="home-change"></p>
      ${ready.length < all.length ? `<p class="muted small">Chargement ${ready.length}/${all.length}…</p>` : ''}
      <div class="btn-row"><a class="btn-small" href="#/value">Évolution de la valeur</a><a class="btn-small" href="#/review">Revue des états</a></div>`;
    if (ready.length === all.length) {
      const byDex = Object.fromEntries(ready.map(id => [id, entriesCache.get(id)]));
      valueSummary(byDex).then(r => {
        const el = document.getElementById('home-change');
        if (el && r.change30 != null) el.innerHTML = `30 jours : ${changeText(r.change30, r.pct30)}`;
      });
    }
  }
}

// ---------- Settings ----------
const unmatchedCount = () => new Set(getState().dex.unmatched.map(r => r.id)).size;

// Réglages in 4 folded groups (sections moved as they are: their handlers stay attached).
const SETTING_GROUPS = [
  ['🔔 Alertes et annonces', ['Annonces eBay', 'Alertes et vendeur']],
  ['💲 Prix et états', ['Prix', 'Valeur selon l’état']],
  ['🗂 Affichage', ['Progression', 'Classeur', 'Périmètre du master set']],
  ['💾 Données', ['Dex', 'Sauvegarde']],
];
const settingsOpen = new Set();
function groupSettings() {
  const sections = [...app.querySelectorAll(':scope > section')];
  const byTitle = new Map(sections.map(sec => [sec.querySelector('h2')?.textContent.trim(), sec]));
  for (const [title, names] of SETTING_GROUPS) {
    const d = document.createElement('details');
    d.className = 'set-group'; d.open = settingsOpen.has(title);
    d.addEventListener('toggle', () => d.open ? settingsOpen.add(title) : settingsOpen.delete(title));
    d.innerHTML = `<summary>${title}</summary>`;
    for (const n of names) { const sec = byTitle.get(n); if (sec) { d.appendChild(sec); byTitle.delete(n); } }
    app.appendChild(d);
  }
  for (const sec of byTitle.values()) app.appendChild(sec); // anything not grouped stays at the end
}

function renderSettings() {
  setHeader('Réglages', false);
  const s = getState().settings;
  app.innerHTML = `
    <section class="list-card form">
      <h2>Prix</h2>
      <div class="switch-row"><span>Devise affichée</span>
        <div class="seg small-seg">${['CAD', 'USD'].map(c =>
          `<button data-currency="${c}" class="${s.currency === c ? 'on' : ''}">${c}</button>`).join('')}</div>
      </div>
      <label class="field" style="margin-top:14px">Taux USD → CAD
        <input id="rate" type="number" inputmode="decimal" step="0.01" min="0.5" max="3" value="${s.usdToCad}">
      </label>
      <p class="muted small">Les prix TCGplayer sont en dollars US, convertis avec ce taux.</p>
    </section>
    <section class="list-card form">
      <h2>Valeur selon l’état</h2>
      <p class="muted small">Pourcentage du prix TCGplayer (≈ Near Mint) selon l’état de ta carte. Une version sans état compte comme NM. Une carte gradée utilise le prix que tu saisis. Sert aussi aux annonces eBay (état non précisé = LP).</p>
      ${['NM', 'LP', 'MP', 'HP', 'DMG'].map(k => `<label class="switch-row"><span>${condLabel(k)}</span>
        <span><input class="pct-input" type="number" inputmode="numeric" min="0" max="200" step="1" data-coef="${k}"
          value="${Math.round(s.conditionCoefficients[k] * 100)}"> %</span></label>`).join('')}
      <a class="btn-secondary file-btn" href="#/review" style="margin-top:10px">Revue rapide des états</a>
    </section>
    <section class="list-card form">
      <h2>Progression</h2>
      <div class="seg wide-seg">
        <button data-mode="card" class="${s.progressMode === 'card' ? 'on' : ''}">Par carte</button>
        <button data-mode="version" class="${s.progressMode === 'version' ? 'on' : ''}">Par version</button>
      </div>
      <p class="muted small">Par carte : une version possédée suffit. Par version : normale, reverse, holo… comptent chacune.</p>
    </section>
    <section class="list-card form">
      <h2>Classeur</h2>
      <div class="seg wide-seg">
        <button data-slots="card" class="${s.binderSlots !== 'version' ? 'on' : ''}">Une carte par case</button>
        <button data-slots="version" class="${s.binderSlots === 'version' ? 'on' : ''}">Une case par version</button>
      </div>
      <p class="muted small">Onglet Collection, vue Classeur : une case par carte, ou une case pour chaque version (normale, reverse, tampons…).</p>
    </section>
    <section class="list-card form">
      <h2>Périmètre du master set</h2>
      <p class="muted small">Types de versions spéciales (Dex, Bulbapedia) à inclure. Décochés : pas affichés, pas comptés dans la progression ni le master set, mais toujours enregistrés.</p>
      ${FAMILIES.map(f => `<label class="switch-row"><span>${esc(f.label)}</span>
        <input type="checkbox" data-family="${f.id}" ${s.hiddenFamilies.includes(f.id) ? '' : 'checked'}></label>`).join('')}
      <label class="field" style="margin-top:14px">Seuil « Rare / long terme » (CA$)
        <input id="rare-above" type="number" inputmode="decimal" step="10" min="0" value="${s.rareAbove}">
      </label>
      <p class="muted small">Une version plus chère que ce prix passe dans « Rare / long terme ». Toujours rares : Staff, Distributor Meeting, Wizard World, Pokémon Day, Championships, tampons magasins rares, Gold Star.</p>
    </section>
    <section class="list-card form">
      <h2>Annonces eBay</h2>
      <label class="field">« Bonne affaire » : au moins … % sous le prix TCGplayer
        <input id="deal-pct" type="number" inputmode="decimal" step="5" min="0" max="90" value="${s.dealPct}">
      </label>
      <p class="muted small">Une annonce sous ton prix max d’une carte (à régler dans sa fiche) est aussi une bonne affaire. Les cartes gradées ne sont pas comparées au prix raw.</p>
      <label class="field">Mot de passe des annonces (le même que le secret EBAY_DATA_KEY sur GitHub)
        <input id="ebay-pass" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(getListingsPass())}">
      </label>
      <p class="muted small" id="ebay-pass-status">Gardé seulement sur ce téléphone, jamais dans le dépôt ni dans la sauvegarde.</p>
    </section>
    <section class="list-card form">
      <h2>Alertes et vendeur</h2>
      <p class="muted small">Le Worker regarde les nouvelles annonces eBay au Canada toutes les 5 minutes et t’envoie une notification ntfy pour les bonnes affaires de tes versions manquantes.</p>
      <label class="field">Adresse du Worker
        <input id="al-url" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://….workers.dev" value="${esc(alertUrl())}">
      </label>
      <label class="field">Code alertes (le même que le secret ALERT_CODE)
        <input id="al-code" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(alertCode())}">
      </label>
      <p class="muted small">Gardés seulement sur ce téléphone, jamais dans le dépôt ni dans la sauvegarde.</p>
      <label class="field">Alerte si au moins … % sous le prix ajusté à l’état
        <input id="al-pct" type="number" inputmode="decimal" step="5" min="5" max="90" value="${s.alertPct}">
      </label>
      <label class="field">… et si ce prix ajusté vaut au moins (CA$)
        <input id="al-min" type="number" inputmode="decimal" step="5" min="0" value="${s.alertMin}">
      </label>
      <p class="muted small">« Affaire fiable » (avec son) : prix TCGplayer solide, ces deux seuils. « À vérifier » (sans son, ⚠️) : marché mince, sous la référence prudente du % ci-dessus et :</p>
      <label class="field">… au moins … CA$ sous la référence prudente
        <input id="al-check-gap" type="number" inputmode="decimal" step="5" min="0" value="${s.checkGap ?? 10}">
      </label>
      <label class="field">… annonce d’au moins (CA$, aussi pour les versions sans prix de référence)
        <input id="al-check-min" type="number" inputmode="decimal" step="5" min="0" value="${s.checkMin ?? 15}">
      </label>
      <div class="field">Heures silencieuses (heure de Toronto)
        <div class="al-quiet">de <select id="al-from">${hourOptions(s.quietFrom)}</select> à <select id="al-to">${hourOptions(s.quietTo)}</select></div>
      </div>
      <p class="muted small">Pendant ces heures, les alertes attendent et partent en un seul récapitulatif à la fin. Même heure de début et de fin = jamais silencieux.</p>
      <label class="switch-row"><span>Enchères qui se terminent bientôt</span><input type="checkbox" id="al-auctions" ${s.auctionAlerts ? 'checked' : ''}></label>
      <label class="field">Prévenir quand il reste moins de … min (mise actuelle sous le prix ajusté)
        <input id="al-auction-min" type="number" inputmode="numeric" step="15" min="15" max="720" value="${s.auctionMin}">
      </label>
      <p class="muted small">Vérifié toutes les 15 minutes, sauf pendant les heures silencieuses (ces enchères seraient finies au réveil).</p>
      <p class="small" id="al-health">${alertsReady() ? 'État du Worker : vérification…' : ''}</p>
      <div class="btn-stack">
        <button class="btn-primary" id="al-sync">Synchroniser les alertes</button>
        <button class="btn-secondary" id="al-test">Envoyer une notification test</button>
        <button class="btn-secondary" id="al-blocked-btn">Alertes non envoyées (30 j)</button>
      </div>
      <div id="al-blocked"></div>
      <p class="muted small" id="al-status">${alertsReady() ? (lastSync() ? 'Dernière synchronisation : ' + new Date(lastSync()).toLocaleString('fr-CA', { dateStyle: 'medium', timeStyle: 'short' }) + '.' : 'Pas encore synchronisé.') : 'Entre l’adresse et le code.'}</p>
    </section>
    <section class="list-card form">
      <h2>Dex</h2>
      <a class="btn-primary file-btn" href="#/dex">Importer depuis Dex (CSV)</a>
      ${unmatchedCount() ? `<p class="muted small">${unmatchedCount()} carte(s) Dex non reconnue(s) à associer : ouvre la page d’import.</p>` : ''}
    </section>
    <section class="list-card form">
      <h2>Sauvegarde</h2>
      <p class="muted small">${ownedSummary()} cartes cochées · Dernier export :
        ${getState().meta.lastExportAt ? new Date(getState().meta.lastExportAt).toLocaleDateString('fr-CA', { dateStyle: 'long' }) : 'jamais'}</p>
      <div class="btn-stack">
        <button class="btn-primary" id="export">Exporter (fichier JSON)</button>
        ${canShareFile() ? '<button class="btn-secondary" id="share">Enregistrer dans Fichiers / iCloud…</button>' : ''}
        <label class="btn-secondary file-btn">Importer une sauvegarde…
          <input type="file" id="import" accept="application/json,.json" hidden>
        </label>
      </div>
      <p class="muted small" id="persist">Stockage : vérification…</p>
      <h3>Sauvegarde automatique</h3>
      <p class="muted small">Copie chiffrée sur ce téléphone avant l’envoi dans ton Worker (qui ne peut pas la lire), 30 s après chaque changement. La dernière version et une copie par jour pendant 8 jours.</p>
      <label class="field">Mot de passe de sauvegarde (garde-le dans Mots de passe)
        <input id="bk-pass" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(backupPass())}">
      </label>
      <p class="muted small" id="bk-status">${backupGuard() ? `⚠️ Sauvegarde automatique en pause : ton Worker a une sauvegarde de ${backupGuard().cards} cartes, ce téléphone en a ${ownedSummary()}. Restaure-la, ou touche « Sauvegarder maintenant » pour la remplacer.` : !alertsReady() ? 'Entre d’abord l’adresse et le code du Worker (Alertes et vendeur).'
        : !backupPass() ? 'Choisis un mot de passe pour activer la sauvegarde automatique.'
        : lastCloudBackup() ? '✓ Dernière sauvegarde automatique : ' + new Date(lastCloudBackup()).toLocaleString('fr-CA', { dateStyle: 'medium', timeStyle: 'short' }) + '.' : 'Pas encore de sauvegarde automatique.'}</p>
      <div class="btn-stack">
        <button class="btn-secondary" id="bk-now">Sauvegarder maintenant</button>
        <button class="btn-secondary" id="bk-list-btn">Restaurer une sauvegarde automatique…</button>
      </div>
      <div id="bk-list"></div>
    </section>`;
  groupSettings();
  app.insertAdjacentHTML('beforeend', `<p class="muted small" style="text-align:center">Version ${APP_VERSION}</p>`);
  isPersisted().then(ok => {
    const el = document.getElementById('persist');
    if (el) el.textContent = ok ? 'Stockage protégé : le navigateur ne l’effacera pas automatiquement.'
      : 'Stockage non protégé par le navigateur : exporte régulièrement (installer l’app sur l’écran d’accueil aide).';
  });
  app.onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.currency) updateSettings({ currency: b.dataset.currency });
    else if (b.dataset.mode) updateSettings({ progressMode: b.dataset.mode });
    else if (b.dataset.slots) updateSettings({ binderSlots: b.dataset.slots });
    else if (b.id === 'export') downloadExport();
    else if (b.id === 'share') await shareExport();
    else return;
    renderSettings();
  };
  app.onchange = e => {
    const coef = e.target.dataset?.coef;
    if (coef) {
      const v = parseFloat(e.target.value);
      if (v >= 0) updateSettings({ conditionCoefficients: { ...s.conditionCoefficients, [coef]: v / 100 } });
      else e.target.value = Math.round(s.conditionCoefficients[coef] * 100);
      return;
    }
    const fam = e.target.dataset?.family;
    if (!fam) return;
    const hidden = new Set(getState().settings.hiddenFamilies);
    e.target.checked ? hidden.delete(fam) : hidden.add(fam);
    updateSettings({ hiddenFamilies: [...hidden] });
  };
  document.getElementById('import').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const s = await readBackup(file);
      const date = s.exportedAt ? s.exportedAt.toLocaleString('fr-CA', { dateStyle: 'long', timeStyle: 'short' }) : 'inconnue';
      if (confirm(`Importer cette sauvegarde ?\n\n• ${s.cards} cartes cochées (${s.versions} versions)\n• ${s.lists} liste(s)\n• Exportée le ${date}\n\nTa collection actuelle (${ownedSummary()} cartes) sera remplacée.`)) {
        applyBackup(s.data);
        entriesCache.clear();
        alert('Sauvegarde importée.');
      }
    } catch (err) {
      alert(err.message || 'Fichier illisible.');
    }
    renderSettings();
  };
  document.getElementById('rare-above').onchange = e => {
    const v = parseFloat(e.target.value);
    if (v >= 0) updateSettings({ rareAbove: v }); else e.target.value = s.rareAbove;
  };
  document.getElementById('deal-pct').onchange = e => {
    const v = parseFloat(e.target.value);
    if (v >= 0 && v < 100) updateSettings({ dealPct: v }); else e.target.value = s.dealPct;
  };
  document.getElementById('ebay-pass').onchange = async e => {
    setListingsPass(e.target.value.trim());
    const st = document.getElementById('ebay-pass-status');
    st.textContent = 'Vérification…';
    const f = await loadListings();
    st.textContent = { ok: `✓ Mot de passe correct : ${f.items.length} annonce(s).`, bad: '✗ Mot de passe incorrect.',
      nopass: 'Mot de passe effacé.', none: 'Enregistré. Pas encore de fichier d’annonces à ouvrir.' }[f.status];
    updateBadge();
  };
  const alStatus = t => { const el = document.getElementById('al-status'); if (el) el.textContent = t; };
  const resync = async () => {
    if (!alertsReady()) return alStatus('Entre l’adresse et le code.');
    alStatus('Synchronisation…');
    try { const n = await syncAlerts(); const st = await alertStatus();
      alStatus(`✓ Synchronisé : ${n} cartes avec une version manquante. Appels eBay du Worker aujourd’hui : ${st.calls} / ${st.cap}.`); }
    catch (err) { alStatus('✗ ' + err.message); }
  };
  document.getElementById('al-url').onchange = e => { setAlertUrl(e.target.value); e.target.value = alertUrl(); resync(); };
  document.getElementById('al-code').onchange = e => { setAlertCode(e.target.value); resync(); };
  const num = (id, key, ok) => { document.getElementById(id).onchange = e => {
    const v = Number(e.target.value);
    if (ok(v)) { updateSettings({ [key]: v }); resync(); } else e.target.value = getState().settings[key];
  }; };
  num('al-pct', 'alertPct', v => v >= 5 && v < 100);
  num('al-min', 'alertMin', v => v >= 0);
  num('al-from', 'quietFrom', v => v >= 0 && v < 24);
  num('al-to', 'quietTo', v => v >= 0 && v < 24);
  num('al-auction-min', 'auctionMin', v => v >= 15 && v <= 720);
  num('al-check-gap', 'checkGap', v => v >= 0);
  num('al-check-min', 'checkMin', v => v >= 0);
  document.getElementById('al-auctions').onchange = e => { updateSettings({ auctionAlerts: e.target.checked }); resync(); };
  // Worker health: last run, calls of the day, notifications refused by ntfy.
  if (alertsReady()) alertStatus().then(st => {
    const el = document.getElementById('al-health');
    if (!el) return;
    const m = st.last ? Math.round((Date.now() - Date.parse(st.last.at)) / 60000) : null;
    const late = m == null || m > 15;
    el.innerHTML = `${late ? '⚠️' : '✓'} Worker : ${m == null ? 'pas encore de passage' : `dernier passage il y a ${m} min`} · ${st.calls + st.sellerCalls} / ${st.cap} appels eBay aujourd’hui`
      + (st.ntfyFail ? ` · ${st.ntfyFail} envoi${st.ntfyFail > 1 ? 's' : ''} refusé${st.ntfyFail > 1 ? 's' : ''} par ntfy aujourd’hui (codes : ${Object.entries(st.ntfyCodes ?? {}).map(([k, n]) => k + ' ×' + n).join(', ') || '?'})` : '')
      + (st.failed ? ` · ⚠️ ${st.failed} alerte${st.failed > 1 ? 's' : ''} pas encore arrivée${st.failed > 1 ? 's' : ''} (voir le journal)` : '')
      + (st.waiting ? ` · ${st.waiting} alerte${st.waiting > 1 ? 's' : ''} en attente` : '')
      + (st.sales ? ` · enchères vendues lues aujourd’hui : ${st.sales.n} (${st.sales.calls} / ${st.sales.cap} appels)` : '')
      + (st.last?.err ? ` · dernière erreur : ${esc(st.last.err)}` : '');
  }).catch(err => { const el = document.getElementById('al-health'); if (el) el.textContent = '⚠️ Worker : ' + err.message; });

  // Automatic backup
  const bkStatus = t => { const el = document.getElementById('bk-status'); if (el) el.textContent = t; };
  const bkNow = async () => {
    if (!cloudReady()) return bkStatus(!alertsReady() ? 'Entre d’abord l’adresse et le code du Worker.' : 'Choisis un mot de passe de sauvegarde.');
    bkStatus('Sauvegarde…');
    try {
      const big = await biggerRemote();
      if (big && !confirm(`Ton Worker a une sauvegarde de ${big.cards} cartes, ce téléphone en a ${ownedSummary()}. La remplacer quand même ? (Les copies des jours précédents restent.)`)) return bkStatus('Annulé.');
      await backupNow(true); bkStatus('✓ Sauvegardé : ' + new Date().toLocaleString('fr-CA', { dateStyle: 'medium', timeStyle: 'short' }) + '.'); }
    catch (err) { bkStatus('✗ ' + err.message); }
  };
  document.getElementById('bk-pass').onchange = e => {
    if (backupPass() && e.target.value.trim() !== backupPass()
      && !confirm('Changer le mot de passe de sauvegarde ? Les anciennes sauvegardes restent lisibles seulement avec l’ancien.')) { e.target.value = backupPass(); return; }
    setBackupPass(e.target.value); if (backupPass()) bkNow();
  };
  document.getElementById('bk-now').onclick = e => { e.stopPropagation(); bkNow(); };
  document.getElementById('bk-list-btn').onclick = async e => {
    e.stopPropagation();
    const box = document.getElementById('bk-list');
    box.innerHTML = '<p class="muted small">Chargement…</p>';
    try {
      const items = await listBackups();
      box.innerHTML = items.length ? items.map(b => `<button class="link-row" data-bk="${esc(b.key)}">${b.key === 'bk:latest' ? 'La plus récente' : 'Copie du jour'} ·
        ${new Date(b.at).toLocaleString('fr-CA', { dateStyle: 'medium', timeStyle: 'short' })} · ${b.cards} cartes</button>`).join('')
        : '<p class="muted small">Aucune sauvegarde automatique pour l’instant.</p>';
    } catch (err) { box.innerHTML = `<p class="small">✗ ${esc(err.message)}</p>`; }
  };
  document.getElementById('bk-list').onclick = async e => {
    const b = e.target.closest('[data-bk]');
    if (!b) return;
    e.stopPropagation();
    const pass = backupPass() || prompt('Mot de passe de sauvegarde :') || '';
    if (!pass) return;
    try {
      const s = summarize(await fetchBackup(b.dataset.bk, pass));
      const date = s.exportedAt ? s.exportedAt.toLocaleString('fr-CA', { dateStyle: 'long', timeStyle: 'short' }) : 'inconnue';
      if (!confirm(`Restaurer cette sauvegarde ?\n\n• ${s.cards} cartes cochées (${s.versions} versions)\n• ${s.lists} liste(s)\n• Faite le ${date}\n\nTa collection actuelle (${ownedSummary()} cartes) sera remplacée.`)) return;
      applyBackup(s.data);
      entriesCache.clear();
      if (!backupPass()) setBackupPass(pass);
      alert('Sauvegarde restaurée.');
      renderSettings();
    } catch (err) { alert(err.message); }
  };
  document.getElementById('al-sync').onclick = e => { e.stopPropagation(); resync(); };
  document.getElementById('al-blocked-btn').onclick = async e => {
    e.stopPropagation();
    const box = document.getElementById('al-blocked');
    box.innerHTML = '<p class="muted small">Chargement…</p>';
    try {
      const { items, failed = [] } = await alertBlocked();
      const fail = failed.length ? `<p class="small"><b>Pas pu être envoyées par ntfy</b></p>` + failed.map(b => `<div class="al-blocked">
          <a href="${esc(b.u)}" target="_blank" rel="noopener"><b>${esc(b.c)}</b> · ${esc(b.v)}</a>
          <div class="small">${new Date(b.t).toLocaleString('fr-CA', { dateStyle: 'medium', timeStyle: 'short' })} · CA$${b.p}</div>
          <div class="small muted">${esc(b.why)} · ${b.late ? 'envoyée plus tard dans un récapitulatif' : 'pas encore envoyée'}</div></div>`).join('') + '<p class="small"><b>Non envoyées par choix (règles)</b></p>' : '';
      box.innerHTML = fail + (!items.length ? '<p class="muted small">Aucune : toutes les annonces que l’ancienne règle aurait signalées ont été notifiées.</p>'
        : `<p class="muted small">Annonces que l’ancienne règle (prix TCGplayer du jour) aurait notifiées, avec la raison du non-envoi.</p>` + items.map(b => `<div class="al-blocked">
          <a href="https://www.ebay.ca/itm/${esc(b.id)}" target="_blank" rel="noopener"><b>${esc(b.c)}</b> · ${esc(b.v)}</a>
          <div class="small">${new Date(b.t).toLocaleString('fr-CA', { dateStyle: 'medium', timeStyle: 'short' })} · ${b.a ? 'enchère · ' : ''}${esc(b.k ?? 'état ?')} · CA$${b.p} (ancienne réf. CA$${Math.round(b.o)})</div>
          <div class="small muted">${esc(b.why ?? '')}</div></div>`).join(''));
    } catch (err) { box.innerHTML = `<p class="small">✗ ${esc(err.message)}</p>`; }
  };
  document.getElementById('al-test').onclick = async e => {
    e.stopPropagation();
    alStatus('Envoi…');
    try { await alertTest(); alStatus('✓ Notification envoyée : elle doit arriver dans l’app ntfy.'); }
    catch (err) { alStatus('✗ ' + err.message); }
  };
  document.getElementById('rate').onchange = e => {
    const v = parseFloat(e.target.value);
    if (v > 0) updateSettings({ usdToCad: v }); else e.target.value = s.usdToCad;
  };
}

// ---------- List editor ----------
const normalize = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function renderListEditor(id) {
  const list = getList(id);
  if (!list) { location.hash = '#/lists'; return; }
  setHeader('Modifier la liste', true);
  app.innerHTML = `
    <section class="list-card form">
      <label class="field">Nom
        <input id="name" value="${esc(list.name)}" maxlength="40">
      </label>
      <label class="switch-row">
        <span>Inclure toute la lignée d'évolution<br><small class="muted">ex. Charmander + Charmeleon + Charizard</small></span>
        <input type="checkbox" id="evo" ${list.includeEvolutions ? 'checked' : ''}>
      </label>
    </section>

    <section class="list-card">
      <h2>Ajouter un Pokémon</h2>
      <input id="search" type="search" placeholder="Rechercher par nom (anglais)…" autocomplete="off">
      <div id="results" class="result-list"></div>
    </section>

    <section class="list-card">
      <h2>Dans la liste (<span id="count">${list.pokemon.length}</span>)</h2>
      <div id="members" class="result-list"></div>
    </section>

    <button class="btn-danger" id="delete">Supprimer la liste</button>`;

  const $ = s => app.querySelector(s);
  const row = (pid, action, label) => `
    <div class="result-row">
      <img src="${artwork(pid)}" alt="" loading="lazy">
      <span>${esc(pokeName(pid))} <small class="muted">#${pid}</small></span>
      <button class="btn-small" data-${action}="${pid}">${label}</button>
    </div>`;

  const drawMembers = () => {
    $('#count').textContent = list.pokemon.length;
    $('#members').innerHTML = list.pokemon.map(pid => row(pid, 'remove', 'Retirer')).join('')
      || '<p class="muted">Aucun Pokémon pour l’instant.</p>';
  };
  const drawResults = () => {
    const q = normalize($('#search').value.trim());
    if (!q) { $('#results').innerHTML = ''; return; }
    const hits = allPokemon().filter(p => normalize(p.name).includes(q))
      .sort((a, b) => normalize(a.name).startsWith(q) === normalize(b.name).startsWith(q) ? a.id - b.id
        : normalize(a.name).startsWith(q) ? -1 : 1)
      .slice(0, 15);
    $('#results').innerHTML = hits.map(p => list.pokemon.includes(p.id)
      ? row(p.id, 'remove', 'Retirer') : row(p.id, 'add', 'Ajouter')).join('')
      || '<p class="muted">Aucun résultat.</p>';
  };

  $('#name').onchange = e => updateList(id, { name: e.target.value.trim() || list.name });
  $('#evo').onchange = e => updateList(id, { includeEvolutions: e.target.checked });
  $('#search').oninput = drawResults;
  app.onclick = e => {
    const add = e.target.dataset?.add, rem = e.target.dataset?.remove;
    if (add) addToList(id, Number(add));
    else if (rem) removeFromList(id, Number(rem));
    else return;
    drawMembers(); drawResults();
  };
  $('#delete').onclick = () => {
    if (confirm(`Supprimer la liste « ${list.name} » ? Tes cartes cochées sont conservées.`)) {
      deleteList(id); location.hash = '#/lists';
    }
  };
  drawMembers();
}

// ---------- Tabs (bottom bar) ----------
// Collection, Manquantes, Annonces, Listes, Réglages. Other pages (Pokémon, list editor, Dex import) stay under the tab
// they were opened from. The last tab is reopened at launch.
const APP_VERSION = 63; // same number as APP_CACHE in sw.js
const TABS = ['home', 'lists', 'collection', 'buy', 'market', 'settings'];
// Acheter: Manquantes, Session, eBay, Boutiques, Vendeurs (sub tabs in the top bar); the tab reopens the last one.
const BUY = { missing: 'missing', listings: 'listings', shops: 'shops', sellers: 'sellers' };
const BUY_KEY = 'pokecollect:buy';
const TAB_KEY = 'pokecollect:tab';
let currentTab = (() => { try { return localStorage.getItem(TAB_KEY); } catch { return null; } })();
if (['missing', 'listings'].includes(currentTab)) currentTab = 'buy';
if (!TABS.includes(currentTab)) currentTab = 'home';

function setTab(tab) {
  currentTab = tab;
  try { localStorage.setItem(TAB_KEY, tab); } catch { /* private mode */ }
  for (const a of document.querySelectorAll('#tabbar a')) a.classList.toggle('on', a.dataset.tab === tab);
}
function setSub(page, arg) {
  const nav = document.getElementById('subnav'), sub = page === 'missing' && arg === 'session' ? 'session' : BUY[page];
  nav.hidden = !sub;
  if (!sub) return;
  for (const a of nav.querySelectorAll('a[data-sub]')) a.classList.toggle('on', a.dataset.sub === sub);
  nav.querySelector('.legend')?.removeAttribute('open');
  const hash = location.hash.split('?')[0];
  try { localStorage.setItem(BUY_KEY, hash); } catch { /* private mode */ }
  document.getElementById('tab-buy').setAttribute('href', hash);
}
{ let h = null; try { h = localStorage.getItem(BUY_KEY); } catch { /* private mode */ } if (h && /^#\/(missing|listings|shops|sellers)/.test(h)) document.getElementById('tab-buy').setAttribute('href', h); }


// ---------- Router ----------
function route() {
  const [, page, arg] = location.hash.split('/');
  if (!page) { location.replace('#/' + currentTab); return; }
  for (const ev of ['onclick', 'oninput', 'onpointerdown', 'onpointermove', 'onpointerup', 'onpointercancel', 'oncontextmenu', 'onchange', 'onkeydown', 'onsubmit']) app[ev] = null;
  window.scrollTo(0, 0);
  if (page === 'buy') { location.replace(document.getElementById('tab-buy').getAttribute('href') || '#/missing'); return; }
  if (BUY[page]) setTab('buy');
  else if (TABS.includes(page)) setTab(page);
  else setTab(currentTab); // keeps the tab it was opened from highlighted
  setSub(page, arg);
  if (page === 'pokemon') renderPokemon(Number(arg));
  else if (page === 'list') renderListEditor(arg);
  else if (page === 'settings') renderSettings();
  else if (page === 'dex') renderDex();
  else if (page === 'collection') renderCollection();
  else if (page === 'missing') arg === 'session' ? renderSession() : renderMissing();
  else if (page === 'listings') renderListings(arg ? decodeURIComponent(arg) : null);
  else if (page === 'market') renderMarket();
  else if (page === 'shops') renderShops(arg);
  else if (page === 'sellers') renderSellers();
  else if (page === 'review') renderReview();
  else if (page === 'value') renderValue();
  else if (page === 'home') renderToday();
  else renderHome();
}

// A tab tapped again while already on it: back to its top level.
document.getElementById('tabbar').addEventListener('click', e => {
  const a = e.target.closest('a[data-tab]');
  if (a && location.hash === a.getAttribute('href')) { e.preventDefault(); route(); }
  else if (a?.dataset.tab === 'buy' && BUY[location.hash.split('/')[1]]) { e.preventDefault(); location.hash = '#/missing'; } // Acheter again: Manquantes
});
backBtn.addEventListener('click', () => history.length > 1 ? history.back() : (location.hash = '#/' + currentTab));
window.addEventListener('hashchange', route);

await loadData();
route();
setTimeout(() => updateBadge().catch(() => {}), 1500); // after the first screen and its images
setTimeout(() => autoSync().catch(() => {}), 4000);
// Badge on Réglages when an alert could not be sent by ntfy in the last 24 h (details: Réglages > Alertes > journal).
setTimeout(() => { if (alertsReady() && navigator.onLine) alertStatus().then(st => { const b = document.getElementById('settings-badge'); if (b) { b.hidden = !st.failed; b.textContent = st.failed || ''; } }).catch(() => {}); }, 6000);
startAutoBackup();

// Offline support + ask the browser to keep our data.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
requestPersistence();
// No zoom on double tap (iOS sometimes ignores touch-action on some elements). Pinch zoom still works.
document.addEventListener('dblclick', e => e.preventDefault(), { passive: false });
