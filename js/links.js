// "Acheter / vérifier les prix": eBay (sold / for sale), TCGplayer, PriceCharting.
// eBay URL parameters (ebay.ca): _sacat=183454 = CCG Individual Cards, LH_Sold=1&LH_Complete=1 = sold listings,
// LH_PrefLoc=1 = items located in the site's country (Canada on ebay.ca). Plain ebay.ca links open the eBay app
// on iPhone when it is installed (universal links).
import { setBrief } from './api.js';

const STANDARD = { normal: '', holo: 'Holo', reverse: 'Reverse Holo', firstEdition: '1st Edition', wPromo: '' };

// "Torchic 69/106 Emerald Wizard World"
export function searchText(card, v, setName) {
  const official = setBrief(card.setId)?.official;
  const num = /^\d+[a-z]?$/i.test(card.localId) && official ? `${card.localId}/${official}` : card.localId;
  const version = !v ? '' : v.custom ? v.label : STANDARD[v.key] ?? '';
  return [card.name, num, setName, version].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

export function ebayUrl(query, sold) {
  const p = new URLSearchParams({ _nkw: query, _sacat: '183454', LH_PrefLoc: '1' });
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
