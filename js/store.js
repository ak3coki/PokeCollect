// Collection state, saved in the browser (localStorage).
//
// Shape (version 1):
// {
//   version: 1,
//   lists: [{ id, name, pokemon: [dexId], includeEvolutions: bool }],
//   cards: {
//     [cardId]: {
//       variants: { [variantKey]: { condition: "NM"|"LP"|"MP"|"HP"|"GRADED", grade: string|null, manualPrice: number|null } },
//       hidden: bool          // wrongly matched card: excluded from grid counts and progress
//     }
//   },
//   settings: { conditionCoefficients: { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25 } }
// }
// variantKey: "normal" | "reverse" | "holo" | "firstEdition" (TCGdex names).
// A card counts as owned when it has at least one variant.
// Later: Dex CSV import, collection value, sync, badges all read/write this same object.

const KEY = 'pokecollect:v1';

export const STARTERS = [1, 4, 7, 152, 155, 158, 252, 255, 258, 387, 390, 393,
  495, 498, 501, 650, 653, 656, 722, 725, 728, 810, 813, 816, 906, 909, 912];

function defaultState() {
  return {
    version: 1,
    lists: [{ id: 'starters', name: 'Starters', pokemon: [...STARTERS], includeEvolutions: false }],
    cards: {},
    settings: { conditionCoefficients: { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25 } },
  };
}

let state = load();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* corrupted or unavailable: start fresh */ }
  return defaultState();
}

export function save() {
  localStorage.setItem(KEY, JSON.stringify(state));
}

export const getState = () => state;

function cardEntry(cardId) {
  return state.cards[cardId] ??= { variants: {}, hidden: false };
}

function cleanup(cardId) {
  const c = state.cards[cardId];
  if (c && !c.hidden && Object.keys(c.variants).length === 0) delete state.cards[cardId];
}

export function isOwned(cardId) {
  const c = state.cards[cardId];
  return !!c && Object.keys(c.variants).length > 0;
}

export function isHidden(cardId) {
  return !!state.cards[cardId]?.hidden;
}

// Quick tap: toggles the base variant (or removes everything if owned).
export function toggleOwned(cardId, baseVariant = 'normal') {
  if (isOwned(cardId)) state.cards[cardId].variants = {};
  else cardEntry(cardId).variants[baseVariant] = { condition: 'NM', grade: null, manualPrice: null };
  cleanup(cardId); save();
}

export function setVariant(cardId, variant, owned) {
  const c = cardEntry(cardId);
  if (owned) c.variants[variant] ??= { condition: 'NM', grade: null, manualPrice: null };
  else delete c.variants[variant];
  cleanup(cardId); save();
}

export function setCondition(cardId, variant, condition, grade = null) {
  const v = state.cards[cardId]?.variants[variant];
  if (!v) return;
  v.condition = condition; v.grade = condition === 'GRADED' ? grade : null;
  save();
}

export function setHidden(cardId, hidden) {
  cardEntry(cardId).hidden = hidden;
  cleanup(cardId); save();
}

export function replaceState(newState) {
  if (!newState || newState.version !== 1 || !Array.isArray(newState.lists)) throw new Error('Fichier invalide');
  state = newState; save();
}

// ---- Lists ----
export const getList = id => state.lists.find(l => l.id === id);

export function createList(name) {
  const list = { id: 'l' + Date.now().toString(36), name: name.trim() || 'Nouvelle liste', pokemon: [], includeEvolutions: false };
  state.lists.push(list); save();
  return list;
}

export function updateList(id, changes) {
  Object.assign(getList(id), changes); save();
}

export function deleteList(id) {
  state.lists = state.lists.filter(l => l.id !== id); save();
}

export function addToList(id, dexId) {
  const l = getList(id);
  if (!l.pokemon.includes(dexId)) { l.pokemon.push(dexId); save(); }
}

export function removeFromList(id, dexId) {
  const l = getList(id);
  l.pokemon = l.pokemon.filter(d => d !== dexId); save();
}
