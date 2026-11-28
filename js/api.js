// TCGdex API access with a browser cache (Cache Storage).
import { getPokemon, allPokemon, getSet, addSet, eraOf } from './data.js';

const API = 'https://api.tcgdex.net/v2/en';
const CACHE = 'tcgdex-v1';
const DAY = 86400000;
const memory = new Map();

// Fetch JSON, reusing a cached copy younger than maxAge.
async function getJSON(url, maxAge) {
  if (memory.has(url)) return memory.get(url);
  const cache = typeof caches !== 'undefined' ? await caches.open(CACHE) : null;
  const hit = cache && await cache.match(url);
  if (hit && Date.now() - Number(hit.headers.get('x-cached-at')) < maxAge) {
    const data = await hit.json(); memory.set(url, data); return data;
  }
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    cache?.put(url, new Response(JSON.stringify(data), { headers: { 'x-cached-at': String(Date.now()) } }));
    memory.set(url, data);
    return data;
  } catch (e) {
    if (hit) return hit.json(); // offline: stale copy is better than nothing
    throw e;
  }
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = name => new RegExp(`(^|[^\\p{L}])${escape(name)}($|[^\\p{L}\\d])`, 'iu');

// Card name contains the Pokémon as a word, but not as part of a longer species
// name (e.g. "Porygon" must not match "Porygon-Z", "Mew" not "Mewtwo").
function nameMatcher(name) {
  const re = wordRe(name);
  const longer = allPokemon().map(p => p.name)
    .filter(n => n !== name && n.length > name.length && re.test(n));
  return cardName => {
    let n = cardName;
    for (const l of longer) n = n.replace(wordRe(l), ' ');
    return re.test(n);
  };
}

async function resolveSet(setId) {
  if (!getSet(setId)) {
    try {
      const d = await getJSON(`${API}/sets/${encodeURIComponent(setId)}`, 30 * DAY);
      addSet(setId, [d.releaseDate ?? '', d.serie?.id ?? '']);
    } catch { addSet(setId, ['', '']); }
  }
  return getSet(setId);
}

// All TCG cards of a Pokémon (variants and TAG TEAMs included), oldest first.
// Returns [{ id, name, localId, setId, setName?, image, date, year, era }]
export async function getPokemonCards(dexId) {
  const { name } = getPokemon(dexId);
  const [byDex, byName] = await Promise.all([
    getJSON(`${API}/cards?dexId=eq:${dexId}`, DAY),
    getJSON(`${API}/cards?name=${encodeURIComponent(name)}`, DAY),
  ]);
  const matches = nameMatcher(name);
  const found = new Map();
  for (const c of byDex) found.set(c.id, c);
  for (const c of byName) if (matches(c.name)) found.set(c.id, c);

  const cards = [];
  for (const c of found.values()) {
    const setId = c.id.slice(0, -(c.localId.length + 1));
    const [date, serie] = await resolveSet(setId);
    if (serie === 'tcgp') continue; // TCG Pocket (digital)
    cards.push({
      id: c.id, name: c.name, localId: c.localId, setId,
      image: c.image ?? null, date, year: date.slice(0, 4), era: eraOf(serie, date),
    });
  }
  const num = s => parseInt(s, 10) || 0;
  return cards.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999')
    || a.setId.localeCompare(b.setId) || num(a.localId) - num(b.localId));
}

// Full card detail (set name, variants, prices). Prices refresh daily.
export const getCard = id => getJSON(`${API}/cards/${encodeURIComponent(id)}`, DAY);

// Best TCGplayer market price (USD) of a card detail, or null.
export function tcgplayerPrice(detail) {
  for (const v of detail.variants_detailed ?? []) {
    const tp = v.pricing?.tcgplayer;
    if (!tp) continue;
    for (const k of ['normal', 'holofoil', 'reverse-holofoil', '1st-edition-holofoil', '1st-edition-normal']) {
      const p = tp[k]?.marketPrice ?? tp[k]?.midPrice;
      if (p != null) return p;
    }
  }
  return null;
}

export const imageUrl = (card, quality = 'low') => card.image ? `${card.image}/${quality}.webp` : null;
