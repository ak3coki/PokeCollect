// Shared UI helpers.
import { imageUrls, setBrief } from './api.js';
import { getState } from './store.js';

export const app = document.getElementById('app');
const titleEl = document.getElementById('title');
const backBtn = document.getElementById('back');

export function setHeader(title, back) {
  titleEl.textContent = title;
  backBtn.hidden = !back;
}

export const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const artwork = id =>
  `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/${id}.png`;
// Prices come in USD (TCGplayer); shown in the chosen currency.
export function toDisplay(usd) {
  const { currency, usdToCad } = getState().settings;
  return usd == null ? null : currency === 'CAD' ? usd * usdToCad : usd;
}
export function money(usd) {
  const v = toDisplay(usd);
  if (v == null) return '';
  const prefix = getState().settings.currency === 'CAD' ? 'CA$' : 'US$';
  return prefix + (v < 100 ? v.toFixed(2) : Math.round(v));
}

// ---- Card images with fallback (TCGdex -> pokemontcg.io -> Bulbagarden -> Limitless -> set tile) ----
// Image URLs that failed are remembered for 14 days so they are not retried on every visit.
const BAD_KEY = 'pokecollect:badimg';
const BAD_TTL = 14 * 86400000;
let bad;
try {
  bad = new Map(Object.entries(JSON.parse(localStorage.getItem(BAD_KEY) || '{}'))
    .filter(([, t]) => Date.now() - t < BAD_TTL));
} catch { bad = new Map(); }
const rememberBad = url => {
  if (!navigator.onLine) return;
  bad.set(url, Date.now());
  try { localStorage.setItem(BAD_KEY, JSON.stringify(Object.fromEntries([...bad].slice(-3000)))); } catch { /* full */ }
};

// Last resort: set logo, set name and number (e.g. "Furious Fists · 12/111").
function placeholder(card) {
  const s = setBrief(card.setId) ?? {};
  const num = /^\d+$/.test(card.localId) && s.official ? `${card.localId}/${s.official}` : card.localId;
  return `<div class="card-ph">${s.logo ? `<img class="set-logo" src="${esc(s.logo)}" alt="" draggable="false">` : ''}
    <b>${esc(s.name ?? card.setName ?? card.setId)}</b><span>${esc(num)}</span><small>${esc(card.name ?? '')}</small></div>`;
}
export function cardImg(card, quality = 'low') {
  const [src, ...rest] = imageUrls(card, quality).filter(u => !bad.has(u));
  if (!src) return placeholder(card);
  const ph = JSON.stringify({ name: card.name, setId: card.setId, setName: card.setName, localId: card.localId });
  return `<img class="card-img" src="${src}" data-alt="${rest.join(' ')}" data-ph="${esc(ph)}" alt="" loading="lazy" draggable="false">`;
}

// Image failed: try the next source, or show the placeholder.
function nextImage(img) {
  rememberBad(img.getAttribute('src'));
  const [next, ...rest] = (img.dataset.alt || '').split(' ').filter(Boolean);
  if (next) { img.dataset.alt = rest.join(' '); img.src = next; }
  else img.outerHTML = placeholder(JSON.parse(img.dataset.ph));
}
document.addEventListener('error', e => {
  if (e.target.matches?.('img.card-img')) nextImage(e.target);
  else if (e.target.matches?.('img.set-logo')) e.target.remove();
}, true);
// pokemontcg.io answers missing cards with a card-back picture (640×892) instead of an error.
document.addEventListener('load', e => {
  const img = e.target;
  if (img.matches?.('img.card-img') && img.src.includes('images.pokemontcg.io')
    && img.naturalWidth === 640 && img.naturalHeight === 892) nextImage(img);
}, true);

// Folded block (filters…): one-line summary, open state kept while the app is open.
const openFolds = new Set();
document.addEventListener('toggle', e => {
  const d = e.target;
  if (d.classList?.contains('fold') && d.id) d.open ? openFolds.add(d.id) : openFolds.delete(d.id);
}, true);
export const fold = (id, summary, inner) =>
  `<details class="fold" id="${id}" ${openFolds.has(id) ? 'open' : ''}><summary>${summary}</summary>${inner}</details>`;
