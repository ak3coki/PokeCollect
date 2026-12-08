// Default online shops for the "Boutiques" tab (Canadian Shopify shops whose catalogue is public JSON).
// Shared by the app (Annonces > Boutiques > Gérer) and tools/shops.mjs. My changes (off, shipping, pick-up, added
// shops) are kept in my settings (settings.shops) and synced to the Worker, where the collection reads them.
//   id, name, url (shop), coll (Pokémon singles collection handles), ship (CA$ per order, null = unknown),
//   free (free shipping from CA$, null = none/unknown), pick (pick-up town when "retrait en magasin" is possible)
// Shipping read on each shop page (December 2026), cheapest option for a few singles; empty = not found.
export const DEFAULT_SHOPS = [
  { id: 'derpy', name: 'Derpy Cards', url: 'https://derpycards.ca', coll: ['pokemon-singles'], ship: 2 },
  { id: 'cardnest', name: 'CardNest', url: 'https://cardnest.ca', coll: ['pokemon-singles', 'premium-pokemon-singles', 'pokemon-singles-2'], ship: 5, free: 99 },
  // 8 Dec, 40 pages: 69 % of 4,400 cards follow TCGplayer (the 96 % of the first 2,000 products was not representative).
  { id: 'exor', name: 'Exor Games', url: 'https://exorgames.com', coll: ['pokemon-singles'], ship: 3.95, free: 200 },
  { id: 'hairyt', name: 'Hairy Tarantula', url: 'https://hairyt.com', coll: ['pokemon-singles'], free: 30, pick: 'Toronto' },
  { id: 'levelup', name: 'Level Up Games', url: 'https://levelupgames.ca', coll: ['pokemon-singles-1'] },
  { id: 'pvp', name: 'PVP Shoppe', url: 'https://pvpshoppe.com', coll: ['pokemon-singles-instock'], ship: 4, free: 20 },
  { id: 'taps', name: 'Taps Games', url: 'https://tapsgames.com', coll: ['pokemon-single-instock'] },
  { id: 'coindujeu', name: 'Le Coin du Jeu', url: 'https://www.lecoindujeu.ca', coll: ['pokemon-singles-in-stock'] },
  { id: 'danireon', name: 'Danireon', url: 'https://danireon.com', coll: ['pokemon-singles'] },
  { id: 'univers', name: 'L’Univers de la Carte', url: 'https://luniversdelacarte.ca', coll: ['all-pokemon-singles'] },
  { id: 'f2f', name: 'Face to Face Games', url: 'https://facetofacegames.com', coll: ['pokemon-singles'], free: 200, pick: 'Toronto' },
  { id: 'pokejeux', name: 'Poké Jeux', url: 'https://www.pokejeux.ca', coll: ['pokemon-single'], free: 200 },
  { id: 'banana', name: 'Banana Games', url: 'https://bananagames.ca', coll: ['pokemon-singles'], free: 300 },
  { id: 'deckout', name: 'Deck Out Gaming', url: 'https://deckoutgaming.ca', coll: ['pokemon-singles-instock'], ship: 14.99, free: 250 },
  { id: 'etb', name: 'Enter the Battlefield', url: 'https://enterthebattlefield.ca', coll: ['pokemon-singles-all'] },
  { id: 'hobbiesville', name: 'Hobbiesville', url: 'https://hobbiesville.com', coll: ['pokemon-singles-2', 'pokemon-scarlet-violet-singles'], free: 175 },
  { id: 'fusion', name: 'Fusion Gaming', url: 'https://fusiongamingonline.com', coll: ['pokemon-singles'] },
  // Small shops (under 5,000 singles, prices not set from TCGplayer), read every 4 hours (December 2026).
  { id: 'pokechalet', name: 'Poké Chalet', url: 'https://pokechalet.com', coll: ['singles'], ship: 5 },
  { id: 'pokeman', name: 'Pokeman Canada', url: 'https://www.pokemancanada.com', coll: ['raw-pokemon-cards'] },
  { id: 'kingdomtitans', name: 'Kingdom Titans', url: 'https://kingdomtitans.cards', coll: ['pokemon-singles'] },
  { id: 'desertcity', name: 'Desert City Games', url: 'https://www.desertcitygamestcg.ca', coll: ['pokemon-singles'], free: 150, pick: 'Kamloops' },
  { id: 'abyss', name: 'Abyss Game Store', url: 'https://abyssgamestore.ca', coll: ['pokemon-singles-in-stock'] }, // 1 935 cards, 60 % follow TCGplayer (8 Dec)
];

// My list: defaults with my changes applied, plus the shops I added. mine = settings.shops: [{ id, on, ship, free, pickOn, ... }]
// pickOn: I pick up in store (shipping 0, badge "retrait <town>"), only for shops with a pick-up town.
export function shopList(mine = []) {
  const byId = new Map(mine.map(s => [s.id, s]));
  // off: reason why a default shop is left out by default (prices that follow TCGplayer: no deal to find). Can be re-enabled.
  const list = DEFAULT_SHOPS.map(d => ({ ship: null, free: null, pick: null, ...d, on: !d.off, pickOn: false, ...(byId.get(d.id) ?? {}) }));
  for (const s of mine) if (s.added && !DEFAULT_SHOPS.some(d => d.id === s.id)) list.push({ ship: null, free: null, pick: null, coll: [], on: true, pickOn: false, ...s });
  return list;
}

// Delivered price of one card bought alone (CA$): shipping unless free from the threshold or picked up.
// Unknown shipping: a prudent estimate (settings.shopShip, 10 CA$ by default) is added, est: true ("port estimé").
export const SHIP_DEFAULT = 10;
export function delivered(price, shop, def = SHIP_DEFAULT) {
  if (shop.pickOn && shop.pick) return { total: price, ship: 0, known: true };
  if (shop.free != null && price >= shop.free) return { total: price, ship: 0, known: true };
  if (shop.ship == null) return { total: price + def, ship: def, known: false, est: true };
  return { total: price + shop.ship, ship: shop.ship, known: true };
}

// "https://Shop.ca/collections/x?y" -> { url: 'https://shop.ca', coll: ['x'] }; null when not a web address.
export function parseShopUrl(text) {
  try {
    const u = new URL(/^https?:\/\//i.test(text.trim()) ? text.trim() : 'https://' + text.trim());
    if (!/\./.test(u.hostname)) return null;
    const coll = u.pathname.match(/\/collections\/([\w-]+)/)?.[1];
    return { url: 'https://' + u.hostname.toLowerCase(), coll: coll ? [coll] : [] };
  } catch { return null; }
}
