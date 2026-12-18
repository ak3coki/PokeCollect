// Alerts and live seller search through my Cloudflare Worker.
// The Worker address and code stay on this phone only (localStorage), never in the backup or the repository.
// "Synchroniser" sends the cards that have a missing version: { cardId: { name, v: [[key, label, custom, missing, usd, tcgKey, typed sales]] } }
// plus the thresholds. Re-sent automatically at start when the collection or the settings changed (max once an hour).
import { getState, isOwned, getCardState } from './store.js';
import { visibleVersions, priceUSD } from './collection.js';
import { loadAllCards } from './allcards.js';
import { getSetNames } from './api.js';

const URL_KEY = 'pokecollect:alert-url', CODE_KEY = 'pokecollect:alert-code', SIG_KEY = 'pokecollect:alert-sig', AT_KEY = 'pokecollect:alert-at';
const get = k => { try { return localStorage.getItem(k) ?? ''; } catch { return ''; } };
const put = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} };

export const alertUrl = () => get(URL_KEY);
export const alertCode = () => get(CODE_KEY);
export function setAlertUrl(u) {
  u = u.trim().replace(/\/+$/, '');
  if (u && !/^https:\/\//.test(u)) u = 'https://' + u;
  put(URL_KEY, u);
}
export const setAlertCode = c => put(CODE_KEY, c.trim());
export const alertsReady = () => !!(alertUrl() && alertCode());

async function call(path, body) {
  if (!alertsReady()) throw new Error('Adresse ou code du Worker manquant (Réglages).');
  let r;
  try {
    r = await fetch(alertUrl() + path, { method: body ? 'POST' : 'GET', headers: { 'X-Alert-Code': alertCode(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
  } catch { throw new Error('Worker injoignable (adresse incorrecte ou pas de réseau).'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Erreur ${r.status}.`);
  return d;
}
export const alertStatus = () => call('/status');
export const alertTest = () => call('/test', {});
export const alertBlocked = () => call('/blocked');
export const sellerSearch = seller => call('/seller', { seller });

// What was pasted for a seller -> its eBay user ID (lower case). Accepted: the ID, a profile link (ebay.ca/usr/<id>),
// a listing link or number (ebay.ca/itm/<n>: the Worker reads its seller, 1 eBay call). A store link (ebay.ca/str/…)
// gives the store name, which is not the ID: refused with an explanation.
export function parseSeller(text) {
  const t = String(text ?? '').trim();
  if (!t) return {};
  const item = t.match(/\/itm\/(?:[^/?#]*\/)?(\d{9,15})/)?.[1] ?? (/^\d{9,15}$/.test(t) ? t : null);
  if (item) return { item };
  const sm = t.match(/(?:https?:\/\/)?(?:www\.)?(ebay\.(?:io|us|to))\/m\/([A-Za-z0-9_-]{3,24})/i);
  if (sm) return { short: `https://${sm[1].toLowerCase()}/m/${sm[2]}` }; // share link of the eBay app: my Worker reads where it leads
  if (/ebay\.[a-z.]+\/str\//i.test(t)) return { error: 'C’est un lien de boutique : le nom de boutique n’est pas l’identifiant du vendeur. Colle plutôt le lien d’une de ses annonces (ebay.ca/itm/…) ou de son profil (ebay.ca/usr/…).' };
  const id = (t.match(/ebay\.[a-z.]+\/usr\/([^/?#\s]+)/i)?.[1] ?? t).replace(/^@/, '').replace(/\s+/g, '').toLowerCase();
  return /^[\w.\-*]{1,64}$/.test(id) ? { id } : { error: `Je ne reconnais pas « ${t.slice(0, 60)} ». Colle le lien d’une de ses annonces (ebay.io/m/… ou ebay.ca/itm/…), de son profil (ebay.ca/usr/…), ou son identifiant.` };
}
export async function resolveSeller(text) {
  const p = parseSeller(text);
  if (p.error) throw new Error(p.error);
  if (p.item) return (await call('/seller-id', { item: p.item })).seller;
  if (p.short) return (await call('/seller-id', { link: p.short })).seller;
  return p.id ?? null;
}

const allCards = () => new Promise(resolve => {
  let last = null;
  loadAllCards(d => { last = d; if (d.complete) resolve(d); }).then(() => resolve(last), () => resolve(last));
});

// TCGplayer series of a version ("productId|finish"): the Worker reads its 30-day median and reliability in data/ref-stats.json.
// Sales typed on the card sheet, last 30 days: [[total CA$, condition, date]] (the Worker adds its auction sales).
const typedSales = (cardId, key) => {
  const since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const l = (getCardState(cardId)?.sales?.[key] ?? []).filter(x => x.d >= since && x.p > 0).slice(-60)
    .map(x => [Math.round((x.p + (x.s ?? 0)) * 100) / 100, x.k ?? null, x.d]);
  return l.length ? l : null;
};
const tcgKey = (card, v) => (v.custom ? (v.tcg?.p && v.tcg?.sub ? `${v.tcg.p}|${v.tcg.sub}` : null) : card.tcg?.ref?.[v.key]) ?? null;

async function payload() {
  const [data, setNames] = await Promise.all([allCards(), getSetNames().catch(() => ({}))]);
  const s = getState().settings, cards = {};
  for (const dex of data?.ids ?? []) for (const card of data.byDex[dex] ?? []) {
    if (cards[card.id]) continue;
    const versions = visibleVersions(card);
    if (!versions.some(v => !isOwned(card.id, v.key))) continue;
    const set = setNames[card.setId] ?? card.setName ?? card.setId;
    cards[card.id] = { name: `${card.name} ${card.localId} (${set})`,
      v: versions.map(v => [v.key, v.label, v.custom ? 1 : 0, isOwned(card.id, v.key) ? 0 : 1, priceUSD(card, v) ?? null, tcgKey(card, v), typedSales(card.id, v.key)]) };
  }
  const settings = { rate: s.usdToCad, pct: s.alertPct, min: s.alertMin, quietFrom: s.quietFrom, quietTo: s.quietTo,
    dealPct: s.dealPct, coefs: s.conditionCoefficients, auctions: !!s.auctionAlerts, auctionMin: s.auctionMin,
    checkGap: s.checkGap ?? 10, checkMin: s.checkMin ?? 15, shopShip: s.shopShip ?? 10, shops: s.shops ?? [],
    favSellers: s.favSellers ?? [], favAlert: !!s.favAlert };
  return { cards, settings, complete: !!data?.complete };
}
// Short fingerprint of what would be sent (to know whether a new sync is needed).
const sigOf = p => { let h = 0; const t = JSON.stringify([p.cards, p.settings]); for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return String(h); };

export async function syncAlerts() {
  const p = await payload();
  if (!p.complete) throw new Error('Cartes pas encore toutes chargées : réessaie dans un instant.');
  const d = await call('/sync', { cards: p.cards, settings: p.settings });
  put(SIG_KEY, sigOf(p)); put(AT_KEY, String(Date.now()));
  return d.cards;
}
export const lastSync = () => Number(get(AT_KEY)) || null;

// At start: re-sync quietly when something changed (one KV write on the Worker, at most once an hour).
export async function autoSync() {
  if (!alertsReady() || !navigator.onLine || Date.now() - (lastSync() ?? 0) < 3600e3) return;
  const p = await payload();
  if (!p.complete || sigOf(p) === get(SIG_KEY)) return;
  await call('/sync', { cards: p.cards, settings: p.settings });
  put(SIG_KEY, sigOf(p)); put(AT_KEY, String(Date.now()));
}
