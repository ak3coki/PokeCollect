// Collection state, saved in the browser (localStorage).
//
// Shape (version 1):
// {
//   version: 1,
//   lists: [{ id, name, pokemon: [dexId], includeEvolutions: bool }],
//   cards: {
//     [cardId]: {
//       variants: { [variantKey]: { condition: "NM"|"LP"|"MP"|"HP"|"GRADED", grade: string|null, manualPrice: number|null } },
//       hidden: bool,              // whole card wrongly matched: excluded from grid and progress
//       hiddenVariants: [key],     // single versions that don't really exist
//       custom: [{ key, name }]    // versions created by hand (stamped, prerelease, cosmos holo…)
//     }
//   },
//   settings: {
//     conditionCoefficients: { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25 },
//     currency: "CAD" | "USD", usdToCad: 1.4,
//     progressMode: "card" | "version"   // card: one version is enough; version: each version counts
//   }
// }
// variantKey: "normal" | "reverse" | "holo" | "firstEdition" | "wPromo" (TCGdex names) or a custom key "c…".
// Later: Dex CSV import, collection value, sync, badges all read/write this same object.

const KEY = 'pokecollect:v1';

export const STARTERS = [1, 4, 7, 152, 155, 158, 252, 255, 258, 387, 390, 393,
  495, 498, 501, 650, 653, 656, 722, 725, 728, 810, 813, 816, 906, 909, 912];

const DEFAULT_SETTINGS = {
  conditionCoefficients: { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25 },
  currency: 'CAD', usdToCad: 1.4, progressMode: 'card',
};

function defaultState() {
  return {
    version: 1,
    lists: [{ id: 'starters', name: 'Starters', pokemon: [...STARTERS], includeEvolutions: false }],
    cards: {},
    settings: structuredClone(DEFAULT_SETTINGS),
  };
}

// Fill fields added in later versions of the app.
function withDefaults(s) {
  s.settings = { ...structuredClone(DEFAULT_SETTINGS), ...s.settings };
  s.cards ??= {};
  // Backup tracking: last export, and since when cards changed without export.
  s.meta = { lastExportAt: null, unsavedSince: null, ...s.meta };
  return s;
}

let state = load();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return withDefaults(JSON.parse(raw));
  } catch { /* corrupted or unavailable: start fresh */ }
  return withDefaults(defaultState());
}

export function save() {
  localStorage.setItem(KEY, JSON.stringify(state));
}

// Card changes also mark the collection as "not backed up".
function saveCards() {
  state.meta.unsavedSince ??= Date.now();
  save();
}

export function markExported() {
  state.meta.lastExportAt = Date.now();
  state.meta.unsavedSince = null;
  save();
}

export const getState = () => state;
export const getCardState = cardId => state.cards[cardId];

function cardEntry(cardId) {
  const c = state.cards[cardId] ??= { variants: {}, hidden: false };
  c.hiddenVariants ??= []; c.custom ??= [];
  return c;
}

// Drop entries that hold nothing anymore.
function cleanup(cardId) {
  const c = state.cards[cardId];
  if (c && !c.hidden && !Object.keys(c.variants).length && !c.hiddenVariants?.length && !c.custom?.length) {
    delete state.cards[cardId];
  }
}

const newVariant = () => ({ condition: 'NM', grade: null, manualPrice: null });

export const isOwned = (cardId, variant) => variant
  ? !!state.cards[cardId]?.variants[variant]
  : Object.keys(state.cards[cardId]?.variants ?? {}).length > 0;
export const isHidden = cardId => !!state.cards[cardId]?.hidden;
export const isVariantHidden = (cardId, variant) => !!state.cards[cardId]?.hiddenVariants?.includes(variant);

export function toggleVariant(cardId, variant) {
  setVariant(cardId, variant, !isOwned(cardId, variant));
}

export function setVariant(cardId, variant, owned) {
  const c = cardEntry(cardId);
  if (owned) c.variants[variant] ??= newVariant();
  else delete c.variants[variant];
  cleanup(cardId); saveCards();
}

export function setCondition(cardId, variant, condition, grade = null) {
  const v = state.cards[cardId]?.variants[variant];
  if (!v) return;
  v.condition = condition; v.grade = condition === 'GRADED' ? grade : null;
  saveCards();
}

export function setHidden(cardId, hidden) {
  cardEntry(cardId).hidden = hidden;
  cleanup(cardId); saveCards();
}

export function setVariantHidden(cardId, variant, hidden) {
  const c = cardEntry(cardId);
  c.hiddenVariants = c.hiddenVariants.filter(v => v !== variant);
  if (hidden) c.hiddenVariants.push(variant);
  cleanup(cardId); saveCards();
}

export function addCustomVersion(cardId, name) {
  const c = cardEntry(cardId);
  const key = 'c' + Date.now().toString(36);
  c.custom.push({ key, name: name.trim().slice(0, 40) });
  c.variants[key] = newVariant(); // created because you own it
  saveCards();
  return key;
}

export function removeCustomVersion(cardId, key) {
  const c = cardEntry(cardId);
  c.custom = c.custom.filter(v => v.key !== key);
  delete c.variants[key];
  c.hiddenVariants = c.hiddenVariants.filter(v => v !== key);
  cleanup(cardId); saveCards();
}

export function updateSettings(changes) {
  Object.assign(state.settings, changes); save();
}

export function replaceState(newState) {
  if (!newState || newState.version !== 1 || !Array.isArray(newState.lists)) throw new Error('Fichier invalide');
  state = withDefaults(newState); save();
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
