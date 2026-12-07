// Canadian eBay auctions caught by the Worker in their last 5 minutes (final bid, number of bids), merged by the
// collection Action into data/sales.bin, encrypted with the same password as the listings (Réglages). No title, no
// seller: card, version hints from the title, condition, total CA$ (bid + shipping), end date.
// One of the sales sources of the eBay reference (js/reference.js).
import { unseal } from './seal.js';
import { addSalesSource } from './reference.js';
import { visibleVersions } from './collection.js';
import { versionOf } from './listing-match.js';

const PASS_KEY = 'pokecollect:ebay-pass';
let byCard = null, loading = null;
const memo = new Map(); // cardId -> { key: sales[] }

export function loadAuctionSales() {
  loading ??= (async () => {
    let pass = '';
    try { pass = localStorage.getItem(PASS_KEY) || ''; } catch { /* private mode */ }
    if (!pass) return new Map();
    const sealed = await fetch(new URL('../data/sales.bin', import.meta.url), { cache: 'no-cache' }).then(r => r.ok ? r.arrayBuffer() : null).catch(() => null);
    if (!sealed) return new Map();
    const d = await unseal(sealed, pass).catch(() => ({ sales: [] }));
    const m = new Map();
    for (const s of d.sales ?? []) (m.get(s.c) ?? m.set(s.c, []).get(s.c)).push(s);
    return m;
  })().then(m => { byCard = m; memo.clear(); return m; });
  return loading;
}
export const auctionSalesReady = () => byCard != null;
export function resetAuctionSales() { byCard = null; loading = null; memo.clear(); loadAuctionSales(); }

addSalesSource((card, v) => {
  const list = byCard?.get(card.id);
  if (!list) return [];
  let per = memo.get(card.id);
  if (!per) {
    per = {};
    const versions = visibleVersions(card);
    for (const s of list) {
      const key = versionOf(s.h ?? [], versions).v?.key;
      if (key) (per[key] ??= []).push({ p: s.p, k: s.k ?? null, d: s.d, b: s.b });
    }
    memo.set(card.id, per);
  }
  return per[v.key] ?? [];
});

loadAuctionSales();
