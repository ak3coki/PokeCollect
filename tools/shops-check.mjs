// Shop checks (manual Action "Shops check"). Public shop data only (titles, prices of public shops), no personal data.
//   --price id,id      5 in-stock offers per shop: JSON price, price on the product page (JSON-LD, og:price, Shopify
//                      currency), product .js price, variant and condition read by the app.
//   --align id|domain,…  share of products priced within ±5 % of the TCGplayer market (x rate), and within ±5 % of the
//                      shop's own usual ratio (price synced from TCGplayer with its own exchange rate / markup).
//   --pages n          pages of 250 products read per collection (default 8)
import { readFile, readdir } from 'node:fs/promises';
import { setVersionAliases } from '../js/bulba-parse.js';
import { indexCards, matchCard, excluded, gradeOf, versionHints, versionOf, conditionFromTitle } from '../js/listing-match.js';
import { shopList } from '../js/shops-list.js';
setVersionAliases(JSON.parse(await readFile('data/version-aliases.json', 'utf8')));

const UA = 'PokeCollect-personal/1.0 (personal card collection tracker)';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const json = (f, d) => readFile(f, 'utf8').then(JSON.parse).catch(() => d);
const PAGES = Number(arg('--pages') ?? 8), RATE = 1.4;
const CA = { Cookie: 'localization=CA; cart_currency=CAD' }; // Canadian market (GitHub runners are in the US)
async function get(url, asJson = true, extra = {}) {
  for (let a = 0; a < 2; a++) {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: asJson ? 'application/json' : 'text/html', ...extra }, signal: AbortSignal.timeout(30000) }).catch(() => null);
    if (r?.ok) return asJson ? r.json().catch(() => null) : r.text();
    if (r && (r.status === 429 || r.status === 503) && a === 0) { await sleep(20000); continue; }
    return null;
  }
}
const shopsById = new Map(shopList().map(s => [s.id, s]));
const shopOf = x => shopsById.get(x) ?? { id: x, name: x, url: 'https://' + x.replace(/^https?:\/\//, '').replace(/\/.*$/, ''), coll: [] };

// Card index: my tracked cards (TCGplayer price per version in data/tcgcsv) + 5 $+ cards (data/market/cards.json).
const tracked = (await json('data/alert-cards.json', [])).map(p => ({ n: p.n, index: indexCards(p.cards) }));
const tcg = {}; for (const f of await readdir('data/tcgcsv').catch(() => [])) if (/^\d+\.json$/.test(f)) Object.assign(tcg, (await json('data/tcgcsv/' + f, {})).cards ?? {});
const names = new Map((await json('data/pokemon.json', [])).map(([id, n]) => [id, n]));
const big = await json('data/market/cards.json', []), bigByPid = new Map(big.map(c => [c.p, c])), bigIdx = new Map();
for (const c of big) for (const d of c.d) { const n = names.get(d); if (n) (bigIdx.get(n) ?? bigIdx.set(n, []).get(n)).push({ tcgdexId: 'p' + c.p, num: c.no, set: c.s.replace(/^[A-Z]{2,5}\d*[a-z]?\s*:\s*/, ''), name: c.n }); }
for (const [n, l] of bigIdx) bigIdx.set(n, indexCards(l));
const allNames = [...new Set([...tracked.map(p => p.n), ...bigIdx.keys()])].sort((a, b) => b.length - a.length);
const printing = s => s.replace(/reverse\s*holo(?:foil)?/i, ' reverse holo ').replace(/1st\s*edition/i, ' 1st ').replace(/holofoil/i, ' holo ');
const isNM = vt => /near mint|^\s*nm\b/i.test(vt) || vt === 'Default Title' || vt === '';
// Market price (US $) of a product's NM variant, or null.
function marketOf(p, v) {
  const title = p.title ?? '';
  if (excluded(title) || gradeOf(title)) return null;
  const low = title.toLowerCase(), h = versionHints(`${title} ${printing(v.title ?? '')}`);
  for (const n of allNames) {
    if (!low.includes(n.toLowerCase())) continue;
    const ti = tracked.find(x => x.n === n)?.index, m1 = ti ? matchCard(title, n, ti) : null;
    if (m1?.q === 'S') { const c = tcg[m1.id]; if (!c) return null; const versions = Object.keys(c.base ?? {}).map(key => ({ key, label: key }));
      const vk = versionOf(h, versions).v?.key; return vk ? c.base[vk] ?? null : null; }
    const bi = bigIdx.get(n), m2 = bi ? matchCard(title, n, bi) : null;
    if (m2?.q === 'S') { const c = bigByPid.get(Number(m2.id.slice(1))); const subs = Object.keys(c.v);
      const sub = subs.length === 1 ? subs[0] : subs.find(s => /reverse/i.test(s) === h.includes('reverse') && /1st/i.test(s) === h.includes('1st') && (/holo/i.test(s) === h.includes('holo') || h.includes('reverse')));
      return sub ? c.v[sub][0] / 100 : null; }
  }
  return null;
}

// --dump domain:collection,... : how a shop writes its products (title, options, tags, start of description).
if (arg('--dump')) {
  for (const raw of arg('--dump').split(',')) {
    const [dom, coll] = raw.split(':');
    const d = await get(`https://${dom}/collections/${coll}/products.json?limit=250&page=2`, true, CA) ?? await get(`https://${dom}/collections/${coll}/products.json?limit=12`, true, CA); await sleep(2500);
    console.log(`\n== ${dom}/${coll}`);
    for (const p of (d?.products ?? []).filter((_, i) => i % 20 === 0).slice(0, 10))
      console.log(JSON.stringify({ t: p.title, type: p.product_type, tags: (p.tags ?? []).slice(0, 10), opt: (p.options ?? []).map(o => o.name + ': ' + o.values.join(' / ')), v: (p.variants ?? []).slice(0, 4).map(v => v.title + ' = ' + v.price), body: (p.body_html ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 160) }));
  }
}

// --find shopId:words,... : products of a shop matching some words, every variant with its Canadian JSON price.
if (arg('--find')) {
  for (const raw of arg('--find').split(',')) {
    const [id, q] = raw.split(':'), s = shopOf(id);
    const r = await get(`${s.url}/search/suggest.json?q=${encodeURIComponent(q)}&resources[type]=product&resources[limit]=6`, true, CA); await sleep(2500);
    console.log(`\n== ${s.name} · « ${q} »`);
    for (const p of r?.resources?.results?.products ?? []) {
      const full = (await get(`${s.url}/products/${p.handle}.json`, true, CA))?.product; await sleep(2500);
      console.log(`- ${p.title.slice(0, 80)}\n    ${(full?.variants ?? []).map(v => `${v.title} = ${v.price}${v.compare_at_price ? ' (barré ' + v.compare_at_price + ')' : ''}${v.available ? '' : ' (épuisé)'}`).join(' · ')}`);
    }
  }
}

// --cur id,…: currency seen from the runner (USA) with the Canadian cookie: home page, cart, and 3 product prices
// (to compare with the prices seen from Canada).
if (arg('--cur')) {
  for (const id of arg('--cur').split(',')) {
    const s = shopOf(id);
    const home = await get(s.url + '/', false, CA) ?? ''; await sleep(2500);
    const cart = await get(s.url + '/cart.js', true, CA); await sleep(2500);
    const plain = await get(s.url + '/cart.js', true); await sleep(2500);
    const d = await get(`${s.url}/collections/${s.coll?.[0] ?? 'all'}/products.json?limit=3`, true, CA); await sleep(2500);
    console.log(`${s.name} · page d'accueil ${home.match(/Shopify\.currency\s*=\s*\{"active":"([A-Z]+)"/)?.[1] ?? '?'} (pays ${home.match(/Shopify\.country\s*=\s*"([A-Z]+)"/)?.[1] ?? '?'}) · panier avec cookie ${cart?.currency ?? '?'} · panier sans cookie ${plain?.currency ?? '?'}`);
    for (const p of d?.products ?? []) console.log(`   ${p.handle} · ${p.variants[0]?.title} · ${p.variants[0]?.price}`);
  }
}
if (arg('--price')) {
  for (const id of arg('--price').split(',')) {
    const s = shopOf(id);
    console.log(`\n=== ${s.name} ===`);
    const page = await get(`${s.url}/collections/${s.coll[0]}/products.json?limit=250&page=1`); await sleep(2500);
    const pageCA = await get(`${s.url}/collections/${s.coll[0]}/products.json?limit=250&page=1`, true, CA); await sleep(2500);
    const caPrice = new Map((pageCA?.products ?? []).flatMap(p => p.variants.map(v => [v.id, v.price])));
    const diff = (page?.products ?? []).flatMap(p => p.variants).filter(v => caPrice.has(v.id) && caPrice.get(v.id) !== v.price).length;
    console.log(`Collection page 1 : ${diff} variantes sur ${(page?.products ?? []).flatMap(p => p.variants).length} ont un prix différent avec le marché Canada`);
    const ps = (page?.products ?? []).filter(p => p.variants.some(v => v.available)).slice(0, 5);
    for (const p of ps) {
      const v = p.variants.find(x => x.available);
      const html = await get(`${s.url}/products/${p.handle}?variant=${v.id}`, false, CA) ?? ''; await sleep(2500);
      const pjs = await get(`${s.url}/products/${p.handle}.js`, true, CA); await sleep(2500);
      const jca = (await get(`${s.url}/products/${p.handle}.json`, true, CA))?.product?.variants?.find(x => x.id === v.id)?.price; await sleep(2500);
      const ld = [...html.matchAll(/"price"\s*:\s*"?([\d.]+)"?[^}]{0,200}?"priceCurrency"\s*:\s*"(\w+)"|"priceCurrency"\s*:\s*"(\w+)"[^}]{0,200}?"price"\s*:\s*"?([\d.]+)"?/g)].map(m => (m[1] ?? m[4]) + ' ' + (m[2] ?? m[3]));
      const og = html.match(/og:price:amount"\s+content="([\d.,]+)"/)?.[1], ogc = html.match(/og:price:currency"\s+content="(\w+)"/)?.[1];
      const cur = html.match(/Shopify\.currency\s*=\s*(\{[^}]*\})/)?.[1];
      const vjs = pjs?.variants?.find(x => x.id === v.id);
      const shown = [...html.matchAll(/class="[^"]*price[^"]*"[^>]*>\s*(?:<[^>]+>\s*)*\$\s?([\d,]+\.\d\d)/g)].map(m => m[1]).slice(0, 3);
      console.log(`- ${p.title.slice(0, 60)}\n    variante « ${v.title} » (état lu : ${conditionFromTitle(v.title)?.k ?? '?'}) · JSON (US) ${v.price} · JSON (Canada) ${jca ?? '?'}${v.compare_at_price ? ` (barré ${v.compare_at_price})` : ''}`
        + ` · page JSON-LD ${ld.slice(0, 3).join(' / ') || '?'} · og ${og ?? '?'} ${ogc ?? ''} · .js ${vjs ? (vjs.price / 100).toFixed(2) : '?'} · prix visibles ${shown.join(' / ') || '?'} · devise ${cur ?? '?'}`);
      if (p.variants.length > 1) console.log(`    autres variantes : ${p.variants.map(x => `${x.title}=${x.price}${x.available ? '' : '(0)'}`).join(', ')}`);
    }
  }
}

if (arg('--align')) {
  console.log('\nBoutique · produits lus · cartes comparées (NM) · à ±5 % du market × 1,40 · ratio habituel prix/market · à ±5 % de ce ratio');
  const forced = {};
  for (const raw of arg('--align').split(',')) {
    const [id, h] = raw.split(':'); if (h) forced[id] = h;
    const s = shopOf(id);
    let colls = s.coll ?? [];
    const robots = await fetch(s.url + '/robots.txt', { headers: { 'User-Agent': UA } }).then(r => r.ok ? r.text() : '').catch(() => '');
    if (/Disallow:\s*\/collections\/?\s*$|Disallow:\s*\/\*?products\.json/im.test(robots)) { console.log(`${s.name} · interdit par robots.txt`); continue; }
    let total = null;
    // Shop currency in the Canadian context: a shop still in USD is not Canadian (or has no CA market): skipped.
    const home = await get(s.url + '/', false, CA) ?? ''; await sleep(2500);
    const cur = home.match(/Shopify\.currency\s*=\s*\{"active":"([A-Z]+)"/)?.[1], ctry = home.match(/Shopify\.country\s*=\s*"([A-Z]+)"/)?.[1];
    // The JSON prices are in the shop's own currency: the page shows the visitor's currency (USD from the runner) with
    // its rate; rate 1.0 = that currency is the shop's own. Only a shop whose own currency is not CAD is left out.
    const rate = home.match(/Shopify\.currency\s*=\s*\{"active":"[A-Z]+","rate":"([\d.]+)"/)?.[1];
    if (cur && cur !== 'CAD' && Number(rate) === 1) { console.log(`${s.name} · boutique en ${cur} (pays ${ctry ?? '?'}) : écartée`); continue; }
    if (forced[id]) colls = [forced[id]];
    if (!colls.length) {
      const c = await get(`${s.url}/collections.json?limit=250`); await sleep(2500);
      if (!c) {
        const p = await get(`${s.url}/products.json?limit=1`); await sleep(2500);
        console.log(`${s.name} · ${p ? 'collections.json fermé (Shopify)' : 'pas de JSON Shopify public'}`); continue;
      }
      const all = (c.collections ?? []).filter(x => /pok/i.test(x.handle + x.title)).sort((a, b) => (b.products_count ?? 0) - (a.products_count ?? 0));
      const pk = all.filter(x => /single|unit|carte|card/i.test(x.handle + ' ' + x.title));
      const best = pk[0] ?? all[0];
      if (!best) { console.log(`${s.name} · aucune collection Pokémon (${(c.collections ?? []).length} collections : ${(c.collections ?? []).slice(0, 8).map(x => x.handle).join(', ')})`); continue; }
      colls = [best.handle]; total = best.products_count ?? null;
      console.log(`${s.name} · collection choisie ${best.handle} (autres : ${all.slice(0, 5).map(x => x.handle + ' ' + (x.products_count ?? '?')).join(', ')})`);
    }
    const ratios = []; let read = 0, vintage = 0;
    for (let page = 1; page <= PAGES; page++) {
      const d = await get(`${s.url}/collections/${colls[0]}/products.json?limit=250&page=${page}`, true, CA); await sleep(2500);
      const list = d?.products ?? [];
      for (const p of list) {
        read++;
        if (/base set|jungle|fossil|team rocket|gym (?:heroes|challenge)|neo |expedition|aquapolis|skyridge|\bex (?:ruby|sandstorm|dragon|deoxys|emerald|fire|hidden|team|unseen|delta|legend|holon|crystal|dragon|power)/i.test(p.title)) vintage++;
        const v = p.variants.find(x => isNM(x.title)) ?? (p.variants.length === 1 ? p.variants[0] : null);
        if (!v || !(Number(v.price) > 0)) continue;
        const mk = marketOf(p, v);
        if (mk && mk >= 1) ratios.push(Number(v.price) / mk);
      }
      if (list.length < 250) break;
    }
    if (!ratios.length) { console.log(`${s.name} · ${read} produits · aucune carte comparable`); continue; }
    const sorted = [...ratios].sort((a, b) => a - b), med = sorted[sorted.length >> 1];
    const near = x => ratios.filter(r => Math.abs(r / x - 1) <= 0.05).length / ratios.length * 100;
    console.log(`${s.name} · ${read}${total ? '/' + total : ''} produits · ${ratios.length} comparées · ${Math.round(near(RATE))} % · ratio ${med.toFixed(2)} · ${Math.round(near(med))} %${vintage ? ` · vintage ${vintage}` : ''}`);
  }
}
