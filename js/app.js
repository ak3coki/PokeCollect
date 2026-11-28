import { getState } from './store.js';
import { loadData, getPokemon } from './data.js';
import { getPokemonCards, imageUrl } from './api.js';

const app = document.getElementById('app');
const titleEl = document.getElementById('title');
const backBtn = document.getElementById('back');

export const artwork = id =>
  `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/${id}.png`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function setHeader(title, back) {
  titleEl.textContent = title;
  backBtn.hidden = !back;
}

function renderHome() {
  setHeader('PokeCollect', false);
  const { lists } = getState();
  app.innerHTML = lists.map(list => `
    <section class="list-card">
      <h2>${esc(list.name)}</h2>
      <div class="poke-grid">
        ${list.pokemon.map(id => `
          <a class="poke-tile" href="#/pokemon/${id}">
            <img src="${artwork(id)}" alt="" loading="lazy">
            <div class="name">${esc(getPokemon(id)?.name ?? '#' + id)}</div>
          </a>`).join('')}
      </div>
    </section>`).join('');
}

// Card image, or a placeholder when TCGdex has none (or it fails to load).
const PLACEHOLDER = '<div class="card-ph">Pas d’image</div>';
function thumb(card) {
  const url = imageUrl(card, 'low');
  return url ? `<img class="card-thumb" src="${url}" alt="" loading="lazy">` : PLACEHOLDER;
}
document.addEventListener('error', e => {
  if (e.target.matches?.('img.card-thumb')) e.target.outerHTML = PLACEHOLDER;
}, true);

// Temporary list; becomes the card grid in step 4.
async function renderPokemon(dexId) {
  const p = getPokemon(dexId);
  setHeader(p?.name ?? '?', true);
  app.innerHTML = '<p class="empty">Chargement des cartes…</p>';
  try {
    const cards = await getPokemonCards(dexId);
    app.innerHTML = `<p class="section-title">${cards.length} cartes</p>
      <ul class="card-list">${cards.map(c => `<li>${thumb(c)}
        <span><b>${esc(c.name)}</b><br>${esc(c.setId)} #${esc(c.localId)} · ${c.year || '?'} · ${c.era ?? ''}</span></li>`).join('')}</ul>`;
  } catch {
    app.innerHTML = '<p class="empty">Impossible de charger les cartes. Vérifie ta connexion.</p>';
  }
}

function route() {
  const [, page, arg] = location.hash.split('/');
  window.scrollTo(0, 0);
  if (page === 'pokemon') renderPokemon(Number(arg));
  else renderHome();
}

backBtn.addEventListener('click', () => history.length > 1 ? history.back() : (location.hash = ''));
window.addEventListener('hashchange', route);

await loadData();
route();
