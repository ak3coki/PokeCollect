// "Acheter / vérifier les prix": eBay (sold / for sale), TCGplayer, PriceCharting.
// eBay URL parameters (ebay.ca): _sacat=183454 = CCG Individual Cards, LH_Sold=1&LH_Complete=1 = sold listings,
// LH_LocatedIn=1&_salic=2 = item located in Canada (country 2), as eBay's advanced search builds it.
// (LH_PrefLoc is refused by the eBay app on ebay.ca.) Plain ebay.ca links open the eBay app on iPhone.
import { setBrief } from './api.js';
import { isPromoSet } from './bulba-parse.js';

const STANDARD = { normal: '', holo: 'Holo', reverse: 'Reverse Holo', firstEdition: '1st Edition', wPromo: '' };

const cardNumber = card => {
  const official = setBrief(card.setId)?.official;
  return /^\d+[a-z]?$/i.test(card.localId) && official && !isPromoSet(card.setId) ? `${card.localId}/${official}` : card.localId;
};

// Number as sellers write it: "69/106", "022/189"; promos by their code "SM198", "SWSH071", "XY37",
// else their printed 3-digit number ("006": a bare "6" would match any title with a 6).
export const searchNumber = card => isPromoSet(card.setId) && /^\d+$/.test(card.localId) ? card.localId.padStart(3, '0') : cardNumber(card);

// One eBay search per group of numbers, OR syntax "Torchic (69/106,74/109,XY37)", cut into several searches
// when the keywords get long (eBay cuts long searches; limit not documented: set in the Manquantes length test).
export function groupedQueries(name, numbers, max = 100) {
  const out = [];
  let cur = [];
  const q = list => list.length === 1 ? `${name} ${list[0]}` : `${name} (${list.join(',')})`;
  for (const n of [...new Set(numbers)]) {
    if (cur.length && q([...cur, n]).length > max) { out.push(q(cur)); cur = []; }
    cur.push(n);
  }
  if (cur.length) out.push(q(cur));
  return out;
}

// Numbers that point to one card almost surely, even without the Pokémon name: "69/106", "RC5/RC25", "XY37",
// "SM198", "SWSH071". Not a bare "006" or "18A" (would catch anything).
export const isDistinctive = n => /\d\/\w*\d/.test(n) || /^[A-Z]{2,}\d+$/.test(n);

// eBay length test: a search of about `len` characters ending with the word FINTEST. Kept whole -> no result
// (no title has FINTEST); cut by eBay -> FINTEST is gone from the search box and results show up.
export function lengthTestQuery(numbers, len) {
  const pool = numbers.length ? numbers : ['69/106'];
  const list = [];
  for (let i = 0; `(${[...list, pool[i % pool.length]].join(',')}) FINTEST`.length <= len; i++) list.push(pool[i % pool.length]);
  return `(${list.join(',')}) FINTEST`;
}

// Only the Pokémon names: everything this seller has of them ("(Torchic,Mudkip,Treecko)").
export const sellerNameQueries = (names, max = 100) => groupedQueries('', names, max).map(q => q.trim());

export function ebaySellerUrl(query, seller, sold) {
  const p = new URLSearchParams({ _nkw: query, _sacat: '183454', _ssn: seller });
  if (sold) { p.set('LH_Sold', '1'); p.set('LH_Complete', '1'); }
  return `https://www.ebay.ca/sch/i.html?${p}`;
}

// TCGplayer Mass Entry pre-filled ("c" = lines separated by "||", as deck sites link to it), cut to keep URLs short.
export function tcgMassUrls(lines, maxLen = 1800) {
  const out = [];
  let cur = [];
  const url = l => `https://www.tcgplayer.com/massentry?productline=Pokemon&c=${encodeURIComponent(l.join('||'))}`;
  for (const l of lines) {
    if (cur.length && url([...cur, l]).length > maxLen) { out.push(url(cur)); cur = []; }
    cur.push(l);
  }
  if (cur.length) out.push(url(cur));
  return out;
}

// Version words sellers actually write: "Wizard World", "Staff City Championships", "Reverse Holo".
function versionWords(v) {
  if (!v) return '';
  if (!v.custom) return STANDARD[v.key] ?? '';
  if (/^Deck : /.test(v.label)) return '';                         // deck reprints look like the set card
  if (/world championships? deck/i.test(v.label)) return 'World Championship';
  return v.label.replace(/[()·:]/g, ' ').replace(/\b(exclusive|promo|logo)\b/gi, ' ')
    .split(/\s+/).filter(Boolean).slice(0, 4).join(' ');
}

// eBay: short on purpose (name + number + version), long titles find nothing.  "Torchic 69/106 Wizard World"
export const ebayQuery = (card, v) =>
  [card.name, cardNumber(card), versionWords(v), isPromoSet(card.setId) ? 'promo' : ''].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();

// eBay, graded card at its exact grade: "Torchic 69/106 PSA 9"
export const gradedQuery = (card, o) => [card.name, cardNumber(card), o.gradeCo, o.grade].filter(Boolean).join(' ');

// TCGplayer / PriceCharting search: with the set name.  "Torchic 69/106 Emerald"
export const searchText = (card, v, setName) =>
  [card.name, cardNumber(card), setName, versionWords(v)].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();

export function ebayUrl(query, sold) {
  const p = new URLSearchParams({ _nkw: query, _sacat: '183454', LH_LocatedIn: '1', _salic: '2' });
  if (sold) { p.set('LH_Sold', '1'); p.set('LH_Complete', '1'); }
  return `https://www.ebay.ca/sch/i.html?${p}`;
}

// Product page when tcgcsv knows the product (version product, else the card's base product), else a search.
export function tcgplayerUrl(card, v, query) {
  const id = (v?.custom ? v.tcg?.p : null) ?? (!v?.custom ? card.tcg?.product : null);
  return id ? `https://www.tcgplayer.com/product/${id}`
    : `https://www.tcgplayer.com/search/pokemon/product?productLineName=pokemon&q=${encodeURIComponent(query)}`;
}

export const priceChartingUrl = query => `https://www.pricecharting.com/search-products?type=prices&q=${encodeURIComponent(query)}`;
