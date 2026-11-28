import { getState, getList, createList, updateList, deleteList, addToList, removeFromList } from './store.js';
import { loadData, getPokemon, allPokemon, evolutionLine } from './data.js';
import { app, setHeader, esc, artwork } from './ui.js';
import { renderPokemon } from './pokemon-page.js';

const backBtn = document.getElementById('back');
const pokeName = id => getPokemon(id)?.name ?? '#' + id;

// Pokémon shown for a list: its members, expanded to full evolution lines if enabled.
export function listMembers(list) {
  if (!list.includeEvolutions) return list.pokemon;
  return [...new Set(list.pokemon.flatMap(evolutionLine))];
}

const tile = id => `
  <a class="poke-tile" href="#/pokemon/${id}">
    <img src="${artwork(id)}" alt="" loading="lazy">
    <div class="name">${esc(pokeName(id))}</div>
  </a>`;

// ---------- Home ----------
function renderHome() {
  setHeader('PokeCollect', false);
  const { lists } = getState();
  app.innerHTML = lists.map(list => {
    const members = listMembers(list);
    return `
    <section class="list-card">
      <div class="list-head">
        <h2>${esc(list.name)}</h2>
        <a class="btn-small" href="#/list/${list.id}">Modifier</a>
      </div>
      ${members.length ? `<div class="poke-grid">${members.map(tile).join('')}</div>`
        : '<p class="muted">Liste vide. Appuie sur « Modifier » pour ajouter des Pokémon.</p>'}
    </section>`;
  }).join('') + '<button class="btn-primary" id="new-list">+ Nouvelle liste</button>';

  document.getElementById('new-list').onclick = () => {
    const name = prompt('Nom de la nouvelle liste ?', 'Favoris');
    if (name === null) return;
    location.hash = `#/list/${createList(name).id}`;
  };
}

// ---------- List editor ----------
const normalize = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function renderListEditor(id) {
  const list = getList(id);
  if (!list) { location.hash = ''; return; }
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
      deleteList(id); location.hash = '';
    }
  };
  drawMembers();
}

// ---------- Router ----------
function route() {
  const [, page, arg] = location.hash.split('/');
  for (const ev of ['onclick', 'onpointerdown', 'onpointermove', 'onpointerup', 'onpointercancel', 'oncontextmenu']) app[ev] = null;
  window.scrollTo(0, 0);
  if (page === 'pokemon') renderPokemon(Number(arg));
  else if (page === 'list') renderListEditor(arg);
  else renderHome();
}

backBtn.addEventListener('click', () => history.length > 1 ? history.back() : (location.hash = ''));
window.addEventListener('hashchange', route);

await loadData();
route();
