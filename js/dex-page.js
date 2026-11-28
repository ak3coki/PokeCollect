// Dex import page: backup first, report, confirm, merge. Unmatched lines can be linked by hand.
import { parseDex, matchDex, makeSetResolver, versionOf, normName } from './dex-parse.js';
import { getSetCards, getPokemonCards, getSetNames } from './api.js';
import { setTables, allPokemon, getPokemon } from './data.js';
import { getState, isOwned, dexKey, mergeDex, updateDex } from './store.js';
import { downloadExport, canShareFile, shareExport } from './backup.js';
import { app, setHeader, esc, cardImg, artwork } from './ui.js';

let pending = null; // { matched, unmatched, japanese } waiting for confirmation

const fmtDate = t => new Date(t).toLocaleString('fr-CA', { dateStyle: 'long', timeStyle: 'short' });
const lineText = r => `${r.name} · ${r.set} #${r.num} · ${r.variant}${r.qty > 1 ? ' ×' + r.qty : ''}`;
const toLine = r => ({ cardId: r.cardId, v: versionOf(r.variant), qty: r.qty, price: r.price });

export function renderDex() {
  setHeader('Import Dex', true);
  const { meta, dex } = getState();
  app.innerHTML = `
    <section class="list-card form">
      <h2>1. Sauvegarde d’abord</h2>
      <p class="muted small">Dernier export : ${meta.lastExportAt ? fmtDate(meta.lastExportAt) : 'jamais'}</p>
      <div class="btn-stack">
        ${canShareFile() ? '<button class="btn-secondary" id="share">Enregistrer dans Fichiers / iCloud…</button>' : ''}
        <button class="btn-secondary" id="export">Télécharger la sauvegarde JSON</button>
      </div>
    </section>
    <section class="list-card form">
      <h2>2. Fichier Dex</h2>
      <p class="muted small">Dans Dex : exporte ta collection en CSV, puis choisis le fichier ici.
        Rien n’est modifié avant ta confirmation, et l’import n’efface jamais rien.</p>
      <label class="btn-primary file-btn">Importer depuis Dex (CSV)
        <input type="file" id="csv" accept=".csv,text/csv,text/plain" hidden>
      </label>
      ${dex.importedAt ? `<p class="muted small">Dernier import Dex : ${fmtDate(dex.importedAt)}</p>` : ''}
    </section>
    <div id="report"></div>
    <div id="leftovers"></div>`;

  app.onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'export') { downloadExport(); renderDex(); }
    else if (b.id === 'share') { if (await shareExport()) renderDex(); }
    else if (b.id === 'confirm') applyPending();
    else if (b.id === 'cancel') { pending = null; document.getElementById('report').innerHTML = ''; }
    else if (b.dataset.link) openLinker(b.dataset.link);
    else if (b.dataset.ignore) ignoreGroup(b.dataset.ignore);
    else if (b.id === 'unignore') { updateDex({ ignored: {} }); alert('Ces lignes reviendront au prochain import.'); drawLeftovers(); }
  };
  document.getElementById('csv').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) analyze(f); };
  drawLeftovers();
}

// ---------- Analysis (dry run) ----------
async function analyze(file) {
  const out = document.getElementById('report');
  out.innerHTML = '<section class="list-card"><p class="muted" id="prog">Lecture du fichier…</p></section>';
  try {
    const rows = parseDex(await file.arrayBuffer());
    const { dexSets, ptcgSets } = setTables();
    const { manual, ignored } = getState().dex;
    pending = await matchDex(rows, {
      resolveSet: makeSetResolver(dexSets, ptcgSets), getSetCards, manual, ignored,
      onProgress: (n, t) => { const p = document.getElementById('prog'); if (p) p.textContent = `Vérification des sets TCGdex… ${n}/${t}`; },
    });
    pending.rows = rows.length;
  } catch (err) {
    pending = null;
    out.innerHTML = `<section class="list-card"><p>${esc(err.message?.startsWith('Ce fichier') ? err.message
      : 'Impossible de vérifier les cartes (connexion ?). Rien n’a été modifié. Réessaie.')}</p></section>`;
    return;
  }
  drawReport();
}

function stats({ matched }) {
  const s = { owned: [], already: [], added: [] };
  for (const r of matched) {
    const v = versionOf(r.variant), key = dexKey(r.cardId, v);
    const exists = key && (isOwned(r.cardId, key) || getState().cards[r.cardId]?.known?.includes(key) || v.custom);
    if (r.qty > 0) (key && isOwned(r.cardId, key) ? s.already : s.owned).push(r);
    else if (!exists) s.added.push(r);
  }
  return s;
}

const details = (title, rows, fmt = lineText) => rows.length ? `
  <details class="report-list"><summary>${title}</summary>
    <ul>${rows.map(r => `<li>${esc(fmt(r))}</li>`).join('')}</ul></details>` : '';

function drawReport() {
  const p = pending, s = stats(p);
  const recent = Date.now() - (getState().meta.lastExportAt ?? 0) < 3600000;
  document.getElementById('report').innerHTML = `
    <section class="list-card report">
      <h2>Rapport (${p.rows} lignes)</h2>
      <p>✅ <b>${s.owned.length}</b> versions possédées à cocher
        ${s.already.length ? `<span class="muted">(+ ${s.already.length} déjà cochées)</span>` : ''}</p>
      ${details('Voir la liste', s.owned)}
      <p>➕ <b>${s.added.length}</b> versions non possédées ajoutées (pastilles grises)</p>
      ${details('Voir la liste', s.added)}
      <p>⚠️ <b>${p.unmatched.length}</b> lignes non reconnues (rien ne sera modifié pour elles)</p>
      ${details('Voir la liste et les raisons', p.unmatched, r => `${lineText(r)} — ${r.reason}`)}
      <p>🇯🇵 <b>${p.japanese.length}</b> cartes japonaises possédées, non importées</p>
      ${details('Voir la liste', p.japanese, r => `${r.name} · ${r.set} #${r.num} · ${r.variant}`)}
      ${recent ? '' : '<p class="warn">Tu n’as pas fait de sauvegarde dans la dernière heure : fais l’étape 1 avant de confirmer.</p>'}
      <div class="btn-stack">
        <button class="btn-primary" id="confirm">Confirmer l’import</button>
        <button class="btn-secondary" id="cancel">Annuler</button>
      </div>
    </section>`;
}

function applyPending() {
  const p = pending;
  if (!p) return;
  if (!confirm('Fusionner ces cartes avec ta collection ? Rien ne sera effacé.')) return;
  const s = stats(p);
  mergeDex(p.matched.map(toLine), { importedAt: Date.now(), unmatched: p.unmatched, japanese: p.japanese });
  pending = null;
  document.getElementById('report').innerHTML = `<section class="list-card"><p>✅ Import terminé :
    ${s.owned.length} versions cochées, ${s.added.length} versions ajoutées.
    ${p.unmatched.length ? 'Les lignes non reconnues sont listées plus bas.' : ''}</p></section>`;
  drawLeftovers();
}

// ---------- Unmatched lines and Japanese cards ----------
function groups() {
  const g = new Map();
  for (const r of getState().dex.unmatched) (g.get(r.id) ?? g.set(r.id, []).get(r.id)).push(r);
  return g;
}

function drawLeftovers() {
  const { dex } = getState();
  const g = groups(), nIgnored = Object.keys(dex.ignored).length;
  document.getElementById('leftovers').innerHTML = `
    ${g.size ? `<section class="list-card">
      <h2>Lignes non reconnues (${g.size} cartes)</h2>
      <p class="muted small">Associe-les toi-même à une carte, ou ignore-les.</p>
      ${[...g].map(([id, rows]) => `
        <div class="dex-row">
          <div><b>${esc(rows[0].name)}</b> <span class="muted small">${esc(rows[0].set)} #${esc(rows[0].num)}</span></div>
          <div class="small">${rows.map(r => `<span class="dex-v ${r.qty ? 'on' : ''}">${esc(r.variant)}${r.qty > 1 ? ' ×' + r.qty : ''}</span>`).join(' ')}</div>
          <div class="muted small">${esc([...new Set(rows.map(r => r.reason))].join(' · '))}</div>
          <div class="dex-actions">
            <button class="btn-small" data-link="${esc(id)}">Associer à une carte…</button>
            <button class="btn-small btn-ghost" data-ignore="${esc(id)}">Ignorer</button>
          </div>
        </div>`).join('')}
    </section>` : ''}
    ${nIgnored ? `<p class="muted small center">${nIgnored} carte(s) ignorée(s). <button class="btn-small btn-ghost" id="unignore">Ne plus ignorer</button></p>` : ''}
    ${dex.japanese.length ? `<section class="list-card">
      ${details(`Cartes japonaises possédées, non importées (${dex.japanese.length})`, dex.japanese,
        r => `${r.name} · ${r.set} #${r.num} · ${r.variant}${r.qty > 1 ? ' ×' + r.qty : ''}`)}
    </section>` : ''}`;
}

function removeGroup(dexId) {
  updateDex({ unmatched: getState().dex.unmatched.filter(r => r.id !== dexId) });
}

function ignoreGroup(dexId) {
  if (!confirm('Ignorer cette carte ? Elle ne sera plus proposée, même au prochain import.')) return;
  updateDex({ ignored: { ...getState().dex.ignored, [dexId]: true } });
  removeGroup(dexId); drawLeftovers();
}

// Manual association: pick a Pokémon, then one of its cards.
function guessPokemon(name) {
  const n = normName(name);
  return allPokemon().filter(p => n.includes(normName(p.name))).sort((a, b) => b.name.length - a.name.length)[0];
}

function openLinker(dexId) {
  const rows = groups().get(dexId);
  if (!rows) return;
  const sheet = document.createElement('div');
  sheet.className = 'sheet-backdrop';
  sheet.innerHTML = `<div class="sheet"><button class="sheet-close" aria-label="Fermer">×</button>
    <div class="sheet-body">
      <h2>Associer « ${esc(rows[0].name)} »</h2>
      <p class="muted small">Dex : ${esc(rows[0].set)} #${esc(rows[0].num)} · ${rows.map(r => esc(r.variant)).join(', ')}</p>
      <input id="lk-search" type="search" placeholder="Pokémon (nom anglais)…" autocomplete="off" value="${esc(guessPokemon(rows[0].name)?.name ?? '')}">
      <div id="lk-results" class="result-list"></div>
    </div></div>`;
  document.body.appendChild(sheet);
  document.body.classList.add('no-scroll');
  requestAnimationFrame(() => sheet.classList.add('open'));
  const close = () => {
    sheet.classList.remove('open'); document.body.classList.remove('no-scroll');
    setTimeout(() => sheet.remove(), 250);
  };
  const $ = s => sheet.querySelector(s);
  const results = $('#lk-results');

  const search = () => {
    const q = normName($('#lk-search').value);
    if (!q) { results.innerHTML = ''; return; }
    results.innerHTML = allPokemon().filter(p => normName(p.name).includes(q)).slice(0, 12).map(p => `
      <div class="result-row"><img src="${artwork(p.id)}" alt="" loading="lazy">
        <span>${esc(p.name)} <small class="muted">#${p.id}</small></span>
        <button class="btn-small" data-poke="${p.id}">Voir ses cartes</button></div>`).join('')
      || '<p class="muted">Aucun résultat.</p>';
  };
  const showCards = async dex => {
    results.innerHTML = '<p class="muted">Chargement des cartes…</p>';
    try {
      const [cards, names] = await Promise.all([getPokemonCards(dex), getSetNames().catch(() => ({}))]);
      results.innerHTML = `<p class="muted small">Cartes de ${esc(getPokemon(dex).name)} : touche la bonne.</p>
        <div class="link-grid">${cards.map(c => `
          <button class="link-card" data-card="${esc(c.id)}" data-label="${esc(`${names[c.setId] ?? c.setId} #${c.localId}`)}">
            ${cardImg(c)}<span>${esc(names[c.setId] ?? c.setId)}<br>#${esc(c.localId)} · ${c.year || '?'}</span>
          </button>`).join('')}</div>`;
    } catch { results.innerHTML = '<p class="muted">Impossible de charger les cartes (connexion ?).</p>'; }
  };

  $('#lk-search').oninput = search;
  sheet.onclick = e => {
    if (e.target === sheet || e.target.closest('.sheet-close')) { close(); return; }
    const b = e.target.closest('button');
    if (b?.dataset.poke) showCards(Number(b.dataset.poke));
    else if (b?.dataset.card) {
      if (!confirm(`Associer « ${rows[0].name} » (Dex ${rows[0].set} #${rows[0].num}) à la carte ${b.dataset.label} ?\nSes ${rows.length} version(s) Dex y seront ajoutées.`)) return;
      updateDex({ manual: { ...getState().dex.manual, [dexId]: b.dataset.card } });
      mergeDex(rows.map(r => toLine({ ...r, cardId: b.dataset.card })), {});
      removeGroup(dexId);
      close(); drawLeftovers();
    }
  };
  search();
}
