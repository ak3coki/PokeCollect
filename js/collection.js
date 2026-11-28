// Cards of a Pokémon with their versions (variants), progress and master set counting.
import { getPokemonCards, getTcgdexVariants, getPtcgVariants, ptcgKey, toCard, getCard, variantPrice, tcgplayerPrice, VARIANTS } from './api.js';
import { getState, getCardState, isOwned, isHidden, isVariantHidden, ensureCustom, toggleVariant } from './store.js';
import { loadBulba } from './bulba.js';
import { signature, tierOf } from './bulba-parse.js';

const ORDER = ['normal', 'holo', 'reverse', 'firstEdition', 'wPromo'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

// TCGplayer catalogue from tcgcsv.com, built daily by tools/tcgcsv.mjs (the app never calls tcgcsv).
const tcgMemory = new Map();
export function loadTcg(dexId) {
  if (!tcgMemory.has(dexId)) tcgMemory.set(dexId, fetch(new URL(`../data/tcgcsv/${dexId}.json`, import.meta.url))
    .then(r => r.ok ? r.json() : null).catch(() => null));
  return tcgMemory.get(dexId);
}

// Which versions exist: TCGplayer finishes from tcgcsv when it knows the card, else pokemontcg.io
// (what TCGplayer sells), else TCGdex flags, else "normal". Also keeps pokemontcg.io prices (USD).
function attachBaseVersions(cards, tdv, ptcg) {
  for (const c of cards) {
    const pk = ptcg && ptcgKey(c);
    const prices = pk && ptcg[pk];
    const tcg = Object.keys(c.tcg?.base ?? {});
    c.baseVersions = tcg.length ? tcg : prices ? Object.keys(prices) : (tdv[c.id]?.length ? tdv[c.id] : ['normal']);
    c.prices = { ...(prices || {}) };
    for (const k in c.prices) if (c.prices[k] == null) delete c.prices[k];
  }
  return cards;
}

// Standard versions with no pokemontcg.io price: TCGplayer price from the TCGdex card detail
// (cached one day). Returns true if a price was added.
async function addTcgdexPrices(cards) {
  const queue = cards.filter(c => c.baseVersions.some(k => c.prices[k] == null && c.tcg?.base?.[k] == null));
  let added = false;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let c; (c = queue.shift());) {
      const d = await getCard(c.id).catch(() => null);
      if (!d) continue;
      for (const k of Object.keys(VARIANTS)) {
        const p = variantPrice(d, k) ?? (c.baseVersions.length === 1 && c.baseVersions[0] === k ? tcgplayerPrice(d) : null);
        if (p != null && c.prices[k] == null) { c.prices[k] = p; added = true; }
      }
    }
  }));
  return added;
}

// Bulbapedia catalogue: special versions on known cards, and cards the Pokémon list missed.
async function attachBulba(dexId, cards) {
  const [cat, tcg] = await Promise.all([loadBulba(dexId).catch(() => null), loadTcg(dexId)]);
  for (const c of cards) attachTcg(c, tcg);
  if (!cat) return cards;
  const byId = new Map(cards.map(c => [c.id, c]));
  for (const e of cat.cards) {
    if (!e.tcgdexId) continue;
    let c = byId.get(e.tcgdexId);
    if (!c && e.card) {
      c = await toCard(e.card, e.card.setId).catch(() => null);
      if (!c) continue;
      c.fromBulba = true; attachTcg(c, tcg); byId.set(c.id, c); cards.push(c);
    }
    if (!c) continue;
    c.bulba = e.versions; c.star = e.star;
    if (!c.image && e.image) c.bulbaImage = e.image;
  }
  const num = s => parseInt(s, 10) || 0;
  return cards.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999')
    || a.setId.localeCompare(b.setId) || num(a.localId) - num(b.localId));
}

function attachTcg(c, tcg) {
  const e = tcg?.cards?.[c.id];
  if (e) c.tcg = { ...e, updated: tcg.updated };
}

// Cards of a Pokémon, each with `baseVersions`. Renders right away with TCGdex data;
// if pokemontcg.io answers later, `onUpgrade(cards)` is called with refined versions.
export async function getEntries(dexId, onUpgrade) {
  const [base, tdv] = await Promise.all([
    getPokemonCards(dexId),
    getTcgdexVariants(dexId).catch(() => ({})),
  ]);
  const cards = await attachBulba(dexId, base);
  const ptcgPromise = getPtcgVariants(dexId).catch(() => null);
  const ptcg = await Promise.race([ptcgPromise, sleep(400).then(() => undefined)]);
  const copy = list => list.map(c => ({ ...c, prices: { ...c.prices } }));
  // Later: pokemontcg.io versions/prices if it was slow, then TCGdex prices for what is still missing.
  const later = async () => {
    let list = cards;
    if (ptcg === undefined) {
      const p = await ptcgPromise;
      list = attachBaseVersions(copy(cards), tdv, p);
      if (p) onUpgrade?.(list);
    }
    const more = copy(list);
    if (await addTcgdexPrices(more)) onUpgrade?.(more);
  };
  attachBaseVersions(cards, tdv, ptcg);
  later().catch(() => {});
  return cards;
}

// Versions of a card right now: base ones + owned/known standard ones + custom ones (Dex, by hand)
// + Bulbapedia ones not already there. [{ key, label, custom, bulba?, fromBulba? }]
export function versionsOf(card) {
  const st = getCardState(card.id);
  const keys = new Set(card.baseVersions);
  for (const k of [...Object.keys(st?.variants ?? {}), ...(st?.known ?? [])]) if (VARIANTS[k]) keys.add(k);
  const out = ORDER.filter(k => keys.has(k)).map(key => ({ key, label: VARIANTS[key], custom: false }));
  const bulba = new Map((card.bulba ?? []).map(v => [v.sig, v]));
  const tcg = new Map(), wcd = [];
  for (const t of card.tcg?.versions ?? []) t.sig === 'wcd?' ? wcd.push(t) : tcg.set(t.sig, t);
  for (const c of st?.custom ?? []) {
    const sig = c.key.startsWith('b:') ? c.key.slice(2) : signature(c.name);
    const b = sig && bulba.get(sig), t = sig && tcg.get(sig);
    if (b) bulba.delete(sig);
    if (t) tcg.delete(sig);
    out.push({ key: c.key, label: c.name, custom: true, bulba: b || null, tcg: t || null });
  }
  for (const [sig, b] of bulba) {
    const t = tcg.get(sig);
    if (t) tcg.delete(sig);
    out.push({ key: 'b:' + sig, label: b.name, custom: true, bulba: b, tcg: t || null, fromBulba: true });
  }
  for (const [sig, t] of tcg) out.push({ key: 'b:' + sig, label: t.name, custom: true, bulba: null, tcg: t, fromBulba: true });
  // World Championships Deck: TCGplayer names the player, Dex/Bulbapedia the deck. Same version when
  // the player is in the name, or when the card has a single World Championships Deck version.
  for (const t of wcd) {
    const decks = out.filter(v => v.custom && !v.tcg && /world championships? deck/i.test(v.label));
    const same = decks.filter(v => t.player && v.label.toLowerCase().includes(t.player.toLowerCase()));
    const v = same.length === 1 ? same[0] : decks.length === 1 && !same.length ? decks[0] : null;
    if (v) v.tcg = t;
    else {
      const sig = 'wcd:' + (t.player || t.name).toLowerCase().replace(/[^a-z0-9]/g, '');
      const saved = out.find(x => x.key === 'b:' + sig);
      if (saved) saved.tcg = t;
      else out.push({ key: 'b:' + sig, label: `World Championships Deck (${t.player || '?'})`, custom: true, bulba: null, tcg: t, fromBulba: true });
    }
  }
  return out;
}

// Check/uncheck a version. A Bulbapedia version is saved as a custom version the first time.
export function toggleVersion(card, v) {
  if (v.fromBulba) ensureCustom(card.id, v.key, v.label);
  toggleVariant(card.id, v.key);
}

// Families of special versions, each can be left out of the master set in Settings.
// First matching family wins (e.g. "Jumbo (Expansion Stamp)" is Jumbo).
export const FAMILIES = [
  { id: 'jumbo', label: 'Jumbo', re: /\bjumbo\b/i },
  { id: 'theme', label: 'Cartes de decks normaux identiques à la carte du set', re: /^Deck : /i },
  { id: 'asia', label: 'Cartes non anglaises (Asia Promo…)', re: /\basia\b/i },
  { id: 'misprint', label: 'Erreurs d’impression', re: /misprint|error/i },
  { id: 'wcd', label: 'World Championships Deck / Battle Academy', re: /world championships deck|battle academy/i },
  { id: 'ereader', label: 'Variantes e-Reader (« No e-Reader Logo »)', re: /e-reader/i },
  { id: 'play', label: 'Tampons Play! Pokémon / League / Championships (y compris Staff)',
    re: /play! pok|league|championship|staff|prerelease/i },
  { id: 'stores', label: 'Tampons magasins et événements',
    re: /eb games|gamestop|toys .?r.? us|build-a-bear|burger king|pok[eé]mon center|wizard world|gen ?con|distributor meeting|pok[eé]mon day|calendar|trick or trade|beginner.s session|tcg gym/i },
  { id: 'holo', label: 'Holos spéciaux (Cosmos, Tinsel, Sheen, motifs Poké Ball…)',
    re: /cosmos|tinsel|sheen|sequin|vertical line|ball holo|cracked ice|galaxy|mirror|crosshatch|confetti|water web|mirage|ball pattern|energy symbol/i },
];
export const familyOf = name => FAMILIES.find(f => f.re.test(name))?.id ?? null;
export const isFamilyHidden = v => v.custom && getState().settings.hiddenFamilies.includes(familyOf(v.label));

export const visibleVersions = card =>
  isHidden(card.id) ? [] : versionsOf(card).filter(v => !isVariantHidden(card.id, v.key) && !isFamilyHidden(v));

// ---- Prices: TCGplayer (tcgcsv, else pokemontcg.io / TCGdex) > typed by hand > Dex export ----
// { usd, source: 'TCGplayer' | 'manuel' | 'Dex', at? } or null.
export function priceInfo(card, v) {
  const tc = v.custom ? v.tcg?.price : card.tcg?.base?.[v.key];
  if (tc != null) return { usd: tc, source: 'TCGplayer', at: card.tcg.updated };
  const tp = v.custom ? null : card.prices?.[v.key];
  if (tp != null) return { usd: tp, source: 'TCGplayer' };
  const m = getCardState(card.id)?.prices?.[v.key];
  if (m != null) return { usd: m, source: 'manuel' };
  const st = getState(), d = st.dexPrices?.[card.id]?.[v.key];
  if (d != null) return { usd: d, source: 'Dex', at: st.dex.pricesAt };
  return null;
}
export const priceUSD = (card, v) => priceInfo(card, v)?.usd ?? null;

// ---- Master set: tiers and missing value ----

// "core" or "rare": rare stamps/events (Staff, Championships…), Gold Star cards, or a price above the threshold.
export function tierOfVersion(card, v) {
  if (card.star) return 'rare';
  let t = v.bulba ? v.bulba.tier : v.custom ? tierOf(v.label) : 'core';
  const p = priceUSD(card, v), s = getState().settings;
  if (t === 'core' && p != null && p * s.usdToCad > s.rareAbove) t = 'rare';
  return t;
}

// { core: { owned, total, missingUSD, unpriced }, all: {…} } over unique cards.
export function masterStats(cards) {
  const z = () => ({ owned: 0, total: 0, missingUSD: 0, unpriced: 0 });
  const out = { core: z(), all: z() }, seen = new Set();
  for (const c of cards) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    for (const v of visibleVersions(c)) {
      const own = isOwned(c.id, v.key), p = priceUSD(c, v);
      for (const s of tierOfVersion(c, v) === 'core' ? [out.core, out.all] : [out.all]) {
        s.total++;
        if (own) s.owned++;
        else if (p != null) s.missingUSD += p;
        else s.unpriced++;
      }
    }
  }
  return out;
}

// Things to look at by hand: catalogue doubts, and Dex versions that Bulbapedia puts on another card.
export async function toCheck(dexId, cards) {
  const [cat, tcg] = await Promise.all([loadBulba(dexId).catch(() => null), loadTcg(dexId)]);
  const out = [...(cat?.toCheck ?? []), ...(tcg?.toCheck ?? []).map(t => ({
    card: `TCGplayer · ${t.group}${t.number ? ' #' + t.number : ''}`, what: t.product, reason: t.reason }))];
  const where = new Map();
  for (const c of cards) for (const v of c.bulba ?? []) (where.get(v.sig) ?? where.set(v.sig, []).get(v.sig)).push(c);
  for (const c of cards) {
    for (const x of getCardState(c.id)?.custom ?? []) {
      const sig = x.key.startsWith('b:') ? null : signature(x.name);
      const elsewhere = sig && !(c.bulba ?? []).some(v => v.sig === sig) && where.get(sig)?.filter(o => o.id !== c.id);
      if (elsewhere?.length) out.push({ card: `${c.name} · ${c.setId} #${c.localId}`, what: x.name,
        reason: `Bulbapedia met cette version sur ${elsewhere.map(o => `${o.setId} #${o.localId}`).join(', ')}, pas sur cette carte` });
    }
  }
  return out;
}

// { owned, total } following the progress mode setting. Cards are de-duplicated by id
// (a TAG TEAM card in two Pokémon of the same list counts once).
export function progress(cards) {
  const mode = getState().settings.progressMode;
  const seen = new Set();
  let owned = 0, total = 0;
  for (const c of cards) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    const vs = visibleVersions(c);
    if (!vs.length) continue;
    const n = vs.filter(v => isOwned(c.id, v.key)).length;
    if (mode === 'version') { total += vs.length; owned += n; }
    else { total += 1; owned += n > 0 ? 1 : 0; }
  }
  return { owned, total, pct: total ? Math.round(owned / total * 100) : 0 };
}
