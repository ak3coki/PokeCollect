// Collection state, saved in the browser (localStorage).
//
// Shape (version 1):
// {
//   version: 1,
//   lists: [{ id, name, pokemon: [dexId], includeEvolutions: bool }],
//   cards: {
//     [cardId]: {
//       variants: { [variantKey]: { condition: "NM"|"LP"|"MP"|"HP"|"DMG"|"GRADED", gradeCo: "PSA"|"CGC"|"BGS"|null,
//                                  grade: string|null (note, "9"), gradedPrice: usd|null, manualPrice: number|null, qty?: number,
//                                  addedAt: ms (when checked; Dex import date for imported ones) } },
//       hidden: bool,              // whole card wrongly matched: excluded from grid and progress
//       hiddenVariants: [key],     // single versions that don't really exist
//       custom: [{ key, name }],   // versions created by hand or by the Dex import (stamped, cosmos holo…)
//       known: [key],              // standard versions known to exist (Dex import), even if not owned
//       prices: { [key]: usd }     // prices typed by hand
//     }
//   },
//   settings: {
//     conditionCoefficients: { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25, DMG: 0.15 },  // × TCGplayer price (≈ Near Mint)
//     currency: "CAD" | "USD", usdToCad: 1.4,
//     progressMode: "card" | "version",  // card: one version is enough; version: each version counts
//     hiddenFamilies: [family]           // custom version types not shown (see collection.js FAMILIES)
//   },
//   meta: { lastExportAt, unsavedSince },
//   dex: { importedAt, pricesAt, unmatched: [row], japanese: [row], manual: { dexId: cardId }, ignored: { dexId: true } },
//   dexPrices: { [cardId]: { [variantKey]: usd } },  // Price column of the last Dex export
//   extraCards: { [cardId]: card },  links: { [itemId]: { cardId, key, price } }   (see resolve.js)
// }
// variantKey: "normal" | "reverse" | "holo" | "firstEdition" | "wPromo" (TCGdex names) or a custom key "c…".
// Later: Dex CSV import, collection value, sync, badges all read/write this same object.

import { signature } from './bulba-parse.js';

const KEY = 'pokecollect:v1';

export const STARTERS = [1, 4, 7, 152, 155, 158, 252, 255, 258, 387, 390, 393,
  495, 498, 501, 650, 653, 656, 722, 725, 728, 810, 813, 816, 906, 909, 912];

const DEFAULT_SETTINGS = {
  conditionCoefficients: { NM: 1, LP: 0.7, MP: 0.45, HP: 0.25, DMG: 0.15 },
  currency: 'CAD', usdToCad: 1.4, progressMode: 'card',
  hiddenFamilies: ['jumbo', 'theme', 'asia', 'misprint'],
  rareAbove: 150, // CA$: a version worth more is "Rare / long terme"
  dealPct: 20, // Annonces: "Bonne affaire" when the total is at least this % under TCGplayer
  soonHours: 2, // Annonces: "Enchères qui se terminent bientôt" = ending within this many hours
  alertPct: 25, alertMin: 20, // Worker alerts: at least this % under the adjusted price, and that price at least this CA$
  checkGap: 10, checkMin: 15, shops: [], shopShip: 10, // shopShip: prudent shipping (CA$) when a shop's is unknown
  // shops: my changes to the shop list (js/shops-list.js)
  // "À vérifier" alerts (thin market): at least this CA$ under the prudent reference, listing at least this CA$
  auctionAlerts: true, auctionMin: 60, // Worker alerts: auctions ending within this many minutes, current bid under the adjusted price
  quietFrom: 23, quietTo: 7, // Worker alerts: quiet hours (Toronto time), then one summary
  ebaySellers: [], // Manquantes: last 10 eBay sellers searched (newest first)
  scopeVersion: 2,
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
  // Master set scope (v2): World Championships Decks and e-Reader variants now included,
  // deck reprints / non-English / misprints left out by default.
  if (s.settings && s.settings.scopeVersion !== 2 && s.settings.hiddenFamilies) {
    const h = new Set(s.settings.hiddenFamilies.filter(f => f !== 'wcd' && f !== 'ereader'));
    for (const f of ['theme', 'asia', 'misprint']) h.add(f);
    s.settings.hiddenFamilies = [...h]; s.settings.scopeVersion = 2;
  }
  s.settings = { ...structuredClone(DEFAULT_SETTINGS), ...s.settings };
  s.settings.conditionCoefficients = { ...DEFAULT_SETTINGS.conditionCoefficients, ...s.settings.conditionCoefficients };
  s.cards ??= {};
  // Graded cards: old free text "PSA 9" -> company + note.
  for (const c of Object.values(s.cards)) for (const v of Object.values(c.variants ?? {})) {
    const m = v.condition === 'GRADED' && !v.gradeCo && String(v.grade ?? '').match(/^\s*(PSA|CGC|BGS)\s*(.*)$/i);
    if (m) { v.gradeCo = m[1].toUpperCase(); v.grade = m[2].trim() || null; }
    // Owned before dates were kept: the Dex import date (else today).
    if (!v.addedAt) { v.addedAt = s.dex?.importedAt ? new Date(s.dex.importedAt).getTime() : Date.now(); s._migrated = true; }
  }
  // Backup tracking: last export, and since when cards changed without export.
  s.meta = { lastExportAt: null, unsavedSince: null, ...s.meta };
  s.dex = { importedAt: null, pricesAt: null, unmatched: [], japanese: [], manual: {}, ignored: {}, ...s.dex };
  s.dexPrices ??= {};
  s.extraCards ??= {}; // cards missing from the APIs, created by cross-confirmation (resolve.js)
  s.links ??= {};      // "C'est la même que…": to-check item id -> { cardId, key, price, sub, what }
  return s;
}

let state = load();
if (state._migrated) { delete state._migrated; try { save(); } catch {} }

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return withDefaults(JSON.parse(raw));
  } catch { /* corrupted or unavailable: start fresh */ }
  return withDefaults(defaultState());
}

// rev: changes each time the collection or the settings change (screens use it to reuse their calculations).
let rev = 0, warnedFull = false;
export const stateRev = () => rev;
export function save() {
  rev++;
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch (err) {
    // Storage full (or private mode): the change stays in memory until the app closes. Say it once, clearly.
    console.error(err);
    if (!warnedFull) { warnedFull = true; alert('Impossible d’enregistrer sur ce téléphone (stockage plein ?). Tes derniers changements seront perdus à la fermeture : exporte une sauvegarde dans Réglages.'); }
  }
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
  c.hiddenVariants ??= []; c.custom ??= []; c.known ??= [];
  return c;
}

// Drop entries that hold nothing anymore.
function cleanup(cardId) {
  const c = state.cards[cardId];
  if (c && !c.hidden && !Object.keys(c.variants).length && !c.hiddenVariants?.length && !c.custom?.length && !c.known?.length
    && !Object.keys(c.prices ?? {}).length && c.maxCAD == null && !Object.keys(c.sales ?? {}).length) {
    delete state.cards[cardId];
  }
}

const newVariant = (addedAt = Date.now()) => ({ condition: 'NM', grade: null, manualPrice: null, addedAt });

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
  if (condition !== 'GRADED') { v.gradeCo = null; v.gradedPrice = null; }
  saveCards();
}

// Graded card details: { gradeCo, grade, gradedPrice (usd) } (only the fields given).
export function setGrade(cardId, variant, changes) {
  const v = state.cards[cardId]?.variants[variant];
  if (!v) return;
  Object.assign(v, changes, { condition: 'GRADED' });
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

let keySeq = 0;
const newKey = () => 'c' + Date.now().toString(36) + (keySeq++).toString(36);

export function addCustomVersion(cardId, name) {
  const c = cardEntry(cardId);
  const key = newKey();
  c.custom.push({ key, name: name.trim().slice(0, 80) });
  c.variants[key] = newVariant(); // created because you own it
  saveCards();
  return key;
}

// Bulbapedia version saved the first time it is checked (key "b:<signature>").
export function ensureCustom(cardId, key, name) {
  const c = cardEntry(cardId);
  if (!c.custom.some(x => x.key === key)) { c.custom.push({ key, name }); save(); }
}

// ---- Dex import ----
// Where a Dex line lands: standard key, or the custom version with the same name (null if none yet).
export function dexKey(cardId, v) {
  if (v.key) return v.key;
  const n = v.custom.toLowerCase(), sig = signature(v.custom);
  const cs = state.cards[cardId]?.custom ?? [];
  return (cs.find(x => x.name.toLowerCase() === n)
    // Same signature only against versions created from Bulbapedia (Dex has distinct versions
    // like "Play! Pokémon" and "Play! Pokémon (Cosmos Holo)" that must stay apart).
    ?? (sig && cs.find(x => x.key === 'b:' + sig)))?.key ?? null;
}

// Merges matched Dex lines without removing anything. lines: [{ cardId, v: {key}|{custom}, qty, price }]
// A full import (dexInfo.importedAt) replaces all Dex prices with the new ones (USD, dated).
export function mergeDex(lines, dexInfo) {
  if (dexInfo.importedAt) { state.dexPrices = {}; dexInfo.pricesAt = dexInfo.importedAt; }
  state.dexPrices ??= {};
  for (const { cardId, v, qty, price } of lines) {
    const c = cardEntry(cardId);
    let key = dexKey(cardId, v);
    if (!key) { key = newKey(); c.custom.push({ key, name: v.custom }); }
    else if (v.key && !c.known.includes(key)) c.known.push(key);
    if (price != null) (state.dexPrices[cardId] ??= {})[key] = price;
    if (qty > 0) {
      const cur = c.variants[key] ??= newVariant(dexInfo.importedAt ? new Date(dexInfo.importedAt).getTime() : Date.now());
      cur.qty = Math.max(cur.qty ?? 1, qty);
    }
  }
  Object.assign(state.dex, dexInfo);
  saveCards();
}

// Price typed by hand (USD), null to remove it.
export function setManualPrice(cardId, key, usd) {
  const c = cardEntry(cardId);
  c.prices ??= {};
  if (usd == null) delete c.prices[key]; else c.prices[key] = usd;
  cleanup(cardId); saveCards();
}

// eBay sales typed by hand on the card sheet (they count in the eBay reference, js/reference.js):
//   cards[id].sales[versionKey] = [{ p: price CA$, s: shipping CA$, k: condition, d: 'YYYY-MM-DD', t: added (ms) }]
export function addSales(cardId, key, list) {
  if (!list.length) return;
  const c = cardEntry(cardId);
  c.sales ??= {};
  (c.sales[key] ??= []).push(...list);
  saveCards();
}
export function removeSale(cardId, key, t) {
  const c = state.cards[cardId];
  if (!c?.sales?.[key]) return;
  c.sales[key] = c.sales[key].filter(x => x.t !== t);
  if (!c.sales[key].length) delete c.sales[key];
  if (!Object.keys(c.sales).length) delete c.sales;
  cleanup(cardId); saveCards();
}

// My max price for a card (CA$, eBay listings under it are "Bonne affaire"). null removes it.
export function setMaxPrice(cardId, cad) {
  const c = cardEntry(cardId);
  if (cad == null) delete c.maxCAD; else c.maxCAD = cad;
  cleanup(cardId); saveCards();
}

export function saveExtraCard(card) {
  const old = state.extraCards[card.id];
  if (old && JSON.stringify(old) === JSON.stringify(card)) return;
  state.extraCards[card.id] = card; save();
}
export function setLink(id, link) {
  if (link) state.links[id] = link; else delete state.links[id];
  save();
}

export function updateDex(changes) {
  Object.assign(state.dex, changes); save();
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
  state = withDefaults(newState); delete state._migrated; save();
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
