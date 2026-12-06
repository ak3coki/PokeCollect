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
// One refresh at a time, shared by every caller (tab, badge, alerts). Redraws are grouped (at most every 0.6 s);
// when the saved copy already has every Pokémon, the screen is redrawn once at the end only (no flicker at launch).
let reading = null, refresh = null;
export async function loadAllCards(onData) {
  const ids = trackedPokemon(), key = ids.join(',');
  memory ??= await (reading ??= readCopy());
  if (refresh?.key === key) { refresh.listeners.add(onData); onData(refresh.view()); return refresh.promise; }
  const byDex = { ...(memory?.byDex ?? {}) };
  const has = id => Array.isArray(byDex[id]);
  let done = ids.filter(has).length;
  const view = () => ({ byDex, ids, complete: ids.every(has), done, total: ids.length });
  onData(view());
  if (memory && Date.now() - memory.at < MAX_AGE && ids.every(has)) return;

  let quiet = ids.every(has), timer = null, changed = false;
  const listeners = new Set([onData]);
  const flush = () => { clearTimeout(timer); timer = null; const v = view(); for (const f of listeners) f(v); };
  const push = () => { if (!quiet && !timer) timer = setTimeout(flush, 600); };
  const todo = [...ids];
  done = 0;
  const promise = (async () => {
    await Promise.all(Array.from({ length: 3 }, async () => {
      for (let id; (id = todo.shift()) !== undefined;) {
        try {
          byDex[id] = await getEntries(id, up => { byDex[id] = up; push(); });
          changed = true;
        } catch { /* offline: keep the saved copy of this Pokémon */ }
        done++; push();
      }
    }));
    refresh = null;
    quiet = false; // late price upgrades: grouped redraws
    flush();
    return changed;
  })();
  refresh = { key, listeners, view, promise };
  if (!(await promise)) return;
  {
    for (const k of Object.keys(byDex)) if (!ids.includes(Number(k))) delete byDex[k];
    memory = { at: Date.now(), byDex };
    // Let late price upgrades land before saving.
    setTimeout(() => writeCopy({ at: memory.at, byDex }), 5000);
  }
}
