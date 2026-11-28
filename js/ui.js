// Shared UI helpers.
import { imageUrls } from './api.js';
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

// ---- Card images with fallback (TCGdex -> pokemontcg.io -> placeholder) ----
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

const placeholder = label => `<div class="card-ph">Pas d’image${label ? `<small>${esc(label)}</small>` : ''}</div>`;
export function cardImg(card, quality = 'low') {
  const label = `${card.name ?? ''} · ${card.setId} #${card.localId}`;
  const [src, ...rest] = imageUrls(card, quality).filter(u => !bad.has(u));
  if (!src) return placeholder(label);
  return `<img class="card-img" src="${src}" data-alt="${rest.join(' ')}" data-ph="${esc(label)}" alt="" loading="lazy" draggable="false">`;
}

// Image failed: try the next source, or show the placeholder.
function nextImage(img) {
  rememberBad(img.getAttribute('src'));
  const [next, ...rest] = (img.dataset.alt || '').split(' ').filter(Boolean);
  if (next) { img.dataset.alt = rest.join(' '); img.src = next; }
  else img.outerHTML = placeholder(img.dataset.ph);
}
document.addEventListener('error', e => {
  if (e.target.matches?.('img.card-img')) nextImage(e.target);
}, true);
// pokemontcg.io answers missing cards with a card-back picture (640×892) instead of an error.
document.addEventListener('load', e => {
  const img = e.target;
  if (img.matches?.('img.card-img') && img.src.includes('images.pokemontcg.io')
    && img.naturalWidth === 640 && img.naturalHeight === 892) nextImage(img);
}, true);
