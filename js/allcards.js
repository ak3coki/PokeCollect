// All cards of the Pokémon in my lists, for the Collection and Manquantes tabs.
// A copy is kept on the device (Cache Storage) so both tabs work offline (shop, convention);
// ownership always comes live from the store.
import { getState } from './store.js';
import { getEntries } from './collection.js';
import { evolutionLine } from './data.js';

const CACHE = 'pokecollect-snapshot-v1';
const URL_KEY = 'https://cache.local/all-cards';
const MAX_AGE = 12 * 3600 * 1000;

// Pokémon shown for a list: its members, expanded to full evolution lines if enabled.
export function listMembers(list) {
  if (!list.includeEvolutions) return list.pokemon;
  return [...new Set(list.pokemon.flatMap(evolutionLine))];
}

// Every Pokémon of every list, in Pokédex order.
export const trackedPokemon = () => [...new Set(getState().lists.flatMap(listMembers))].sort((a, b) => a - b);

const GEN_START = [1, 152, 252, 387, 494, 650, 722, 810, 906];
export const genOf = dexId => GEN_START.filter(s => dexId >= s).length;

let memory = null; // { at, byDex: { dexId: cards } }

async function readCopy() {
  try {
    const hit = await (await caches.open(CACHE)).match(URL_KEY);
    return hit ? await hit.json() : null;
  } catch { return null; }
}
async function writeCopy(data) {
  try { await (await caches.open(CACHE)).put(URL_KEY, new Response(JSON.stringify(data))); } catch { /* full or unavailable */ }
}

// Calls onData({ byDex, complete, done, total }) with the saved copy right away, then as fresh data arrives.
// Fresh data is fetched when the copy is old, incomplete, or the lists changed.
export async function loadAllCards(onData) {
  const ids = trackedPokemon();
  memory ??= await readCopy();
  const byDex = { ...(memory?.byDex ?? {}) };
  const has = id => Array.isArray(byDex[id]);
  const send = (done, total) => onData({ byDex, ids, complete: ids.every(has), done, total });
  send(ids.filter(has).length, ids.length);
  const fresh = memory && Date.now() - memory.at < MAX_AGE && ids.every(has);
  if (fresh) return;

  const todo = [...ids];
  let done = 0, changed = false;
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let id; (id = todo.shift()) !== undefined;) {
      try {
        byDex[id] = await getEntries(id, up => { byDex[id] = up; send(done, ids.length); });
        changed = true;
      } catch { /* offline: keep the saved copy of this Pokémon */ }
      send(++done, ids.length);
    }
  }));
  if (changed) {
    for (const k of Object.keys(byDex)) if (!ids.includes(Number(k))) delete byDex[k];
    memory = { at: Date.now(), byDex };
    // Let late price upgrades land before saving.
    setTimeout(() => writeCopy({ at: memory.at, byDex }), 5000);
  }
}
