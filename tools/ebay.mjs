// eBay listings in Canada for the tracked Pokémon -> data/listings.json (read by the "Annonces" tab).
// eBay Browse API, item_summary/search, marketplace EBAY_CA, application token (OAuth client credentials).
// Keys come only from the environment (GitHub secrets EBAY_CLIENT_ID / EBAY_CLIENT_SECRET): never written,
// never printed. Calls per run: 1 token + 1 to 4 searches per Pokémon (eBay default quota: 5,000 calls a day).
// Nothing about sellers is kept except their feedback score and % (no user names: "not persisting eBay data").
// If eBay fails, existing listings are kept as they are.
// Usage: node tools/ebay.mjs [--only 255,4] [--fixture file.json]   (fixture = saved search results, no network)
import { readFile, writeFile } from 'node:fs/promises';
import { indexCards, matchCard, excluded, gradeOf, versionHints } from './ebay-match.mjs';

const OUT = 'data/listings.json';
const CATEGORY = '183454'; // CCG Individual Cards
const PER_POKEMON = 200;
const UA = 'PokeCollect-personal/1.0 (personal card collection tracker)';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };

const names = new Map(JSON.parse(await readFile('data/pokemon.json', 'utf8')).map(([id, n]) => [id, n]));
let tracked = JSON.parse(await readFile('data/tracked.json', 'utf8'));
if (arg('--only')) tracked = arg('--only').split(',').map(Number);
const fixture = arg('--fixture') ? JSON.parse(await readFile(arg('--fixture'), 'utf8')) : null;

const old = await readFile(OUT, 'utf8').then(JSON.parse).catch(() => ({ items: [] }));
let calls = 0;

async function token() {
  const id = process.env.EBAY_CLIENT_ID, secret = process.env.EBAY_CLIENT_SECRET;
  if (!id || !secret) return null;
  calls++;
  const r = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'), 'User-Agent': UA },
    body: 'grant_type=client_credentials&scope=' + encodeURIComponent('https://api.ebay.com/oauth/api_scope'),
    signal: AbortSignal.timeout(30000),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error(`jeton refusé (HTTP ${r.status}${d.error ? ', ' + d.error : ''})`);
  return d.access_token;
}

async function search(tok, name) {
  if (fixture) return fixture[name] ?? [];
  const q = new URLSearchParams({
    q: `${name} pokemon card`, category_ids: CATEGORY, limit: String(PER_POKEMON),
    filter: 'itemLocationCountry:CA,deliveryCountry:CA,buyingOptions:{FIXED_PRICE|AUCTION}',
  });
  let url = `https://api.ebay.com/buy/browse/v1/item_summary/search?${q}`;
  const items = [];
  for (let page = 0; url && page < 4 && items.length < PER_POKEMON; page++) {
    calls++;
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${tok}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_CA',
        'X-EBAY-C-ENDUSERCTX': 'contextualLocation=' + encodeURIComponent('country=CA'), 'User-Agent': UA },
      signal: AbortSignal.timeout(30000),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`recherche refusée (HTTP ${r.status}${d.errors?.[0]?.message ? ', ' + d.errors[0].message : ''})`);
    if (page === 0) console.log(`  ${d.total ?? 0} annonces au total chez eBay`);
    items.push(...(d.itemSummaries ?? []));
    url = d.next ?? null;
    await sleep(500);
  }
  return items.slice(0, PER_POKEMON);
}

const money = m => m && m.value != null ? { v: Math.round(Number(m.value) * 100) / 100, c: m.currency } : null;

// One eBay item summary -> compact listing, or null when it is not one of this Pokémon's cards.
function toListing(it, dexId, name, index, firstSeen, now) {
  const title = it.title ?? '';
  if (excluded(title)) return null;
  const m = matchCard(title, name, index);
  if (!m) return null;
  const auction = (it.buyingOptions ?? []).includes('AUCTION') && !(it.buyingOptions ?? []).includes('FIXED_PRICE');
  const price = money(auction ? (it.currentBidPrice ?? it.price) : it.price);
  if (!price) return null;
  const ship = it.shippingOptions?.[0]?.shippingCost;
  const sh = money(ship);
  return {
    id: it.itemId, d: dexId, c: m.id, q: m.q, t: title.slice(0, 120),
    u: it.itemWebUrl, i: it.image?.imageUrl ?? it.thumbnailImages?.[0]?.imageUrl ?? null,
    p: price.v, s: sh ? sh.v : null, cur: price.c, a: auction ? 1 : 0, e: it.itemEndDate ?? null,
    fb: it.seller ? [it.seller.feedbackScore ?? null, it.seller.feedbackPercentage != null ? Number(it.seller.feedbackPercentage) : null] : null,
    g: gradeOf(title), h: versionHints(title), f: firstSeen.get(it.itemId) ?? now,
  };
}

const now = new Date().toISOString();
const firstSeen = new Map(old.items.map(x => [x.id, x.f]));
let tok = null;
try { tok = fixture ? 'fixture' : await token(); }
catch (e) { console.log(`::warning::eBay : ${e.message}. Annonces existantes gardées.`); process.exit(0); }
if (!tok) { console.log('Clés eBay absentes (EBAY_CLIENT_ID / EBAY_CLIENT_SECRET) : rien à faire.'); process.exit(0); }

const fresh = new Map(), done = new Set(), errors = [];
for (const dexId of tracked) {
  const name = names.get(dexId);
  const cat = await readFile(`data/bulba/${dexId}.json`, 'utf8').then(JSON.parse).catch(() => null);
  if (!name || !cat) continue;
  const index = indexCards(cat.cards);
  console.log(`${name} :`);
  try {
    const found = await search(tok, name);
    let kept = 0, sure = 0;
    for (const it of found) {
      const l = toListing(it, dexId, name, index, firstSeen, now);
      if (!l || fresh.has(l.id)) continue;
      fresh.set(l.id, l); kept++; if (l.q === 'S') sure++;
    }
    done.add(dexId);
    console.log(`  ${found.length} lues, ${kept} gardées (${sure} sûres, ${kept - sure} probables)`);
  } catch (e) {
    errors.push(`${name}: ${e.message}`);
    console.log(`::warning::${name} : ${e.message}. Ses annonces existantes sont gardées.`);
  }
}

// Pokémon not searched this time (error, or --only) keep their listings, minus the ended auctions.
const items = [...fresh.values(), ...old.items.filter(x => !done.has(x.d) && !fresh.has(x.id))]
  .filter(x => !x.e || x.e > now);
if (!done.size) { console.log('::warning::Aucune recherche réussie : fichier inchangé.'); process.exit(0); }
await writeFile(OUT, JSON.stringify({ updated: now, calls, items }).replace(/\},\{"id"/g, '},\n{"id"'));
console.log(`${items.length} annonces enregistrées, ${calls} appels eBay utilisés.`);
