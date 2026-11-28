// TCGdex API access with a browser cache (Cache Storage).
import { getPokemon, allPokemon, getSet, addSet, eraOf, getPtcgSet } from './data.js';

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
      addSet(setId, [d.releaseDate ?? '', d.serie?.id ?? '', d.abbreviation?.official ?? '']);
    } catch { addSet(setId, ['', '']); }
  }
  return getSet(setId);
}

// App card object from a TCGdex card brief { id, localId, name, image } (null for TCG Pocket).
export async function toCard(c, setId = c.id.slice(0, -(c.localId.length + 1))) {
  const [date, serie] = await resolveSet(setId);
  if (serie === 'tcgp') return null; // TCG Pocket (digital)
  return { id: c.id, name: c.name, localId: c.localId, setId, image: c.image ?? null, date, year: date.slice(0, 4), era: eraOf(serie, date) };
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
    const card = await toCard(c);
    if (card) cards.push(card);
  }
  const num = s => parseInt(s, 10) || 0;
  return cards.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999')
    || a.setId.localeCompare(b.setId) || num(a.localId) - num(b.localId));
}

// Cards of a set [{ id, localId, name, image }] (Dex import checks).
export const getSetCards = setId => getJSON(`${API}/sets/${encodeURIComponent(setId)}`, 7 * DAY).then(d => d.cards ?? []);

// Full card detail (set name, variants, prices). Prices refresh daily.
export const getCard = id => getJSON(`${API}/cards/${encodeURIComponent(id)}`, DAY);

// Set names (one cached call for all sets). Also keeps logo and card count for image placeholders.
let setNames = null;
const setBriefs = new Map();
export async function getSetNames() {
  if (!setNames) {
    const list = await getJSON(`${API}/sets`, 7 * DAY);
    setNames = Object.fromEntries(list.map(s => [s.id, s.name]));
    for (const s of list) setBriefs.set(s.id, { name: s.name, logo: s.logo ? s.logo + '.png' : null, official: s.cardCount?.official ?? null });
  }
  return setNames;
}
// { name, logo, official } of a set, once getSetNames() has run (else undefined).
export const setBrief = setId => setBriefs.get(setId);

// Variants a card exists in, from its detail (flags + priced variants).
export const VARIANTS = { normal: 'Normale', reverse: 'Reverse holo', holo: 'Holo', firstEdition: '1st edition', wPromo: 'W Promo' };
const PRICE_KEYS = {
  normal: ['normal'], reverse: ['reverse-holofoil'], holo: ['holofoil'],
  firstEdition: ['1st-edition-holofoil', '1st-edition-normal', '1st-edition'], wPromo: [],
};
export function variantPrice(detail, variant) {
  const tp = detail?.pricing?.tcgplayer;
  for (const k of PRICE_KEYS[variant] ?? []) {
    const p = tp?.[k]?.marketPrice ?? tp?.[k]?.midPrice;
    if (p != null) return p;
  }
  return null;
}
export function cardVariants(detail) {
  const out = Object.keys(VARIANTS).filter(v => detail?.variants?.[v] || variantPrice(detail, v) != null);
  return out.length ? out : ['normal'];
}
// Variant checked by a quick tap: the first one the card exists in.
export const baseVariant = detail => cardVariants(detail)[0];

// Grid price: base variant, else any TCGplayer price (USD), or null.
export function tcgplayerPrice(detail) {
  for (const v of cardVariants(detail)) {
    const p = variantPrice(detail, v);
    if (p != null) return p;
  }
  return null;
}

// Image candidates: TCGdex first, then pokemontcg.io (same set name + number), Bulbagarden, Limitless.
export function imageUrls(card, quality = 'low') {
  const urls = [];
  if (card.image) urls.push(`${card.image}/${quality}.webp`);
  const ps = getPtcgSet(card.setId);
  if (ps) {
    const num = /^\d+$/.test(card.localId) ? String(Number(card.localId)) : card.localId;
    urls.push(`https://images.pokemontcg.io/${ps}/${encodeURIComponent(num)}${quality === 'high' ? '_hires' : ''}.png`);
  }
  // Bulbagarden Archives: picture from the card's Bulbapedia page (same set + number, see bulba-build.js).
  if (card.bulbaImage) urls.push(card.bulbaImage);
  // Limitless TCG: recent sets and promos (e.g. MEGA promos that TCGdex has no image for).
  const abbr = getSet(card.setId)?.[2];
  if (abbr && /^\d+$/.test(card.localId)) {
    const n = card.localId.padStart(3, '0');
    urls.push(`https://limitlesstcg.nyc3.cdn.digitaloceanspaces.com/tpci/${abbr}/${abbr}_${n}_R_EN_${quality === 'high' ? 'LG' : 'SM'}.png`);
  }
  return urls;
}

// ---------- Variants ----------
// Small computed results cached like API responses.
async function cachedCompute(key, maxAge, compute) {
  const url = `https://cache.local/${key}`;
  if (memory.has(url)) return memory.get(url);
  const cache = typeof caches !== 'undefined' ? await caches.open(CACHE) : null;
  const hit = cache && await cache.match(url);
  if (hit && Date.now() - Number(hit.headers.get('x-cached-at')) < maxAge) {
    const data = await hit.json(); memory.set(url, data); return data;
  }
  const data = await compute();
  cache?.put(url, new Response(JSON.stringify(data), { headers: { 'x-cached-at': String(Date.now()) } }));
  memory.set(url, data);
  return data;
}

// TCGdex variant flags for all cards of a Pokémon: { cardId: ["normal", "reverse", ...] }
export function getTcgdexVariants(dexId) {
  const { name } = getPokemon(dexId);
  return cachedCompute(`tcgdex-variants-${dexId}`, 7 * DAY, async () => {
    const out = {};
    for (const filter of [`dexId:${dexId}`, `name:${JSON.stringify(name)}`]) {
      for (let page = 1; page < 20; page++) {
        const res = await fetch('https://api.tcgdex.net/v2/graphql', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ query: `{ cards(filters:{${filter}}, pagination:{page:${page},count:100}) { id variants { normal reverse holo firstEdition wPromo } } }` }),
        });
        const list = (await res.json()).data?.cards ?? [];
        for (const c of list) out[c.id] = Object.keys(c.variants ?? {}).filter(k => c.variants[k]);
        if (list.length < 100) break;
      }
    }
    return out;
  });
}

// pokemontcg.io: variants that TCGplayer actually sells, from its price keys.
// { "ptcgSetId/number": ["normal", "reverse", ...] }. Server is unreliable: retries, then gives up.
const PTCG_KEYS = {
  normal: 'normal', holofoil: 'holo', unlimitedHolofoil: 'holo', reverseHolofoil: 'reverse',
  '1stEditionHolofoil': 'firstEdition', '1stEditionNormal': 'firstEdition', '1stEdition': 'firstEdition',
};
const ptcgFetch = async url => {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(25000) });
      if (r.ok) return r.json();
    } catch { /* retry */ }
    await new Promise(res => setTimeout(res, 1500 * (i + 1)));
  }
  throw new Error('pokemontcg.io unavailable');
};
// pokemontcg.io: { "set/number": { versionKey: marketPriceUSD | null } } (versions = what TCGplayer sells).
export function getPtcgVariants(dexId) {
  return cachedCompute(`ptcg-prices-${dexId}`, 7 * DAY, async () => {
    const out = {};
    for (let page = 1; page < 10; page++) {
      const j = await ptcgFetch(`https://api.pokemontcg.io/v2/cards?q=nationalPokedexNumbers:${dexId}&pageSize=250&page=${page}`);
      for (const c of j.data) {
        const prices = {};
        for (const [k, p] of Object.entries(c.tcgplayer?.prices ?? {})) {
          const v = PTCG_KEYS[k];
          if (v) prices[v] ??= p.market ?? p.mid ?? null;
        }
        if (Object.keys(prices).length) out[`${c.set.id}/${c.number}`] = prices;
      }
      if (page * 250 >= j.totalCount) break;
    }
    return out;
  });
}

// Key of a TCGdex card in pokemontcg.io ("set/number"), or null.
export function ptcgKey(card) {
  const ps = getPtcgSet(card.setId);
  if (!ps) return null;
  return `${ps}/${/^\d+$/.test(card.localId) ? String(Number(card.localId)) : card.localId}`;
}
