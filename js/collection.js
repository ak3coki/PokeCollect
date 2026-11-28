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
  for (const k of Object.keys(st?.variants ?? {})) if (VARIANTS[k]) keys.add(k);
  const out = ORDER.filter(k => keys.has(k)).map(key => ({ key, label: VARIANTS[key], custom: false }));
  for (const c of st?.custom ?? []) out.push({ key: c.key, label: c.name, custom: true });
  return out;
}

export const visibleVersions = card =>
  isHidden(card.id) ? [] : versionsOf(card).filter(v => !isVariantHidden(card.id, v.key));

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
