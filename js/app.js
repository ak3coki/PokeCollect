import { getState } from './store.js';

// Temporary names until the local Pokémon data file arrives (step 2).
const NAMES = {
  1: 'Bulbasaur', 4: 'Charmander', 7: 'Squirtle', 152: 'Chikorita', 155: 'Cyndaquil', 158: 'Totodile',
  252: 'Treecko', 255: 'Torchic', 258: 'Mudkip', 387: 'Turtwig', 390: 'Chimchar', 393: 'Piplup',
  495: 'Snivy', 498: 'Tepig', 501: 'Oshawott', 650: 'Chespin', 653: 'Fennekin', 656: 'Froakie',
  722: 'Rowlet', 725: 'Litten', 728: 'Popplio', 810: 'Grookey', 813: 'Scorbunny', 816: 'Sobble',
  906: 'Sprigatito', 909: 'Fuecoco', 912: 'Quaxly',
};

const app = document.getElementById('app');
export const artwork = id =>
  `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/${id}.png`;

function renderHome() {
  const { lists } = getState();
  app.innerHTML = lists.map(list => `
    <section class="list-card">
      <h2>${list.name}</h2>
      <div class="poke-grid">
        ${list.pokemon.map(id => `
          <button class="poke-tile" data-dex="${id}">
            <img src="${artwork(id)}" alt="" loading="lazy">
            <div class="name">${NAMES[id] ?? '#' + id}</div>
          </button>`).join('')}
      </div>
    </section>`).join('');
}

renderHome();
