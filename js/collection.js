// Cards of a Pokémon with their versions (variants), and progress counting.
import { getPokemonCards, getTcgdexVariants, getPtcgVariants, ptcgKey, VARIANTS } from './api.js';
import { getState, getCardState, isOwned, isHidden, isVariantHidden } from './store.js';

const ORDER = ['normal', 'holo', 'reverse', 'firstEdition', 'wPromo'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Which versions exist: pokemontcg.io (what TCGplayer sells) when it knows the card,
// otherwise TCGdex flags, otherwise "normal".
function attachBaseVersions(cards, tdv, ptcg) {
  for (const c of cards) {
    const pk = ptcg && ptcgKey(c);
    c.baseVersions = (pk && ptcg[pk]) || (tdv[c.id]?.length ? tdv[c.id] : ['normal']);
  }
  return cards;
}

// Cards of a Pokémon, each with `baseVersions`. Renders right away with TCGdex data;
// if pokemontcg.io answers later, `onUpgrade(cards)` is called with refined versions.
export async function getEntries(dexId, onUpgrade) {
  const [cards, tdv] = await Promise.all([
    getPokemonCards(dexId),
    getTcgdexVariants(dexId).catch(() => ({})),
  ]);
  const ptcgPromise = getPtcgVariants(dexId).catch(() => null);
  const ptcg = await Promise.race([ptcgPromise, sleep(400).then(() => undefined)]);
  if (ptcg === undefined) {
    ptcgPromise.then(p => { if (p && onUpgrade) onUpgrade(attachBaseVersions(cards.map(c => ({ ...c })), tdv, p)); });
  }
  return attachBaseVersions(cards, tdv, ptcg);
}

// Versions of a card right now: base ones + owned ones + hand-made ones.
// [{ key, label, custom }]
export function versionsOf(card) {
  const st = getCardState(card.id);
  const keys = new Set(card.baseVersions);
  for (const k of [...Object.keys(st?.variants ?? {}), ...(st?.known ?? [])]) if (VARIANTS[k]) keys.add(k);
  const out = ORDER.filter(k => keys.has(k)).map(key => ({ key, label: VARIANTS[key], custom: false }));
  for (const c of st?.custom ?? []) out.push({ key: c.key, label: c.name, custom: true });
  return out;
}

// Families of custom version names (from Dex), each can be hidden in Settings.
// First matching family wins (e.g. "Jumbo (Expansion Stamp)" is Jumbo).
export const FAMILIES = [
  { id: 'jumbo', label: 'Jumbo', re: /^jumbo/i },
  { id: 'wcd', label: 'World Championships Deck / Battle Academy', re: /world championships deck|battle academy/i },
  { id: 'ereader', label: 'Variantes e-Reader (« No e-Reader Logo »)', re: /e-reader/i },
  { id: 'play', label: 'Tampons Play! Pokémon / League / Championships (y compris Staff)',
    re: /play! pok|league|championship|staff|prerelease/i },
  { id: 'stores', label: 'Tampons magasins et événements',
    re: /eb games|gamestop|toys .?r.? us|build-a-bear|burger king|pok[eé]mon center|wizard world|distributor meeting|pok[eé]mon day|calendar|trick or trade|beginner.s session|tcg gym/i },
  { id: 'holo', label: 'Holos spéciaux (Cosmos, Tinsel, Sheen, Sequin, Ball…)',
    re: /cosmos|tinsel|sheen|sequin|vertical line|ball holo|cracked ice|galaxy|mirror/i },
];
export const familyOf = name => FAMILIES.find(f => f.re.test(name))?.id ?? null;
export const isFamilyHidden = v => v.custom && getState().settings.hiddenFamilies.includes(familyOf(v.label));

export const visibleVersions = card =>
  isHidden(card.id) ? [] : versionsOf(card).filter(v => !isVariantHidden(card.id, v.key) && !isFamilyHidden(v));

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
