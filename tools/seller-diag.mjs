// Diagnostic of the "chez ce vendeur" search (manual Action, .github/workflows/seller-diag.yml).
// For each seller: what eBay returns raw, what each filtering step keeps, and the variants (exact name vs lower case,
// with or without category 183454, page cap). Numbers only in the logs: sellers are "vendeur 1", "vendeur 2"…
// Usage: SELLERS="a,b" node tools/seller-diag.mjs <missing.json>
import { readFile } from 'node:fs/promises';
import { setVersionAliases } from '../js/bulba-parse.js';
import { indexCards, matchCard, excluded } from '../js/listing-match.js';
setVersionAliases(JSON.parse(await readFile('data/version-aliases.json', 'utf8')));

const UA = 'PokeCollect-personal/1.0 (personal card collection tracker)';
const API = 'https://api.ebay.com/buy/browse/v1';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const missing = JSON.parse(await readFile(process.argv[2], 'utf8').catch(() => '{}') || '{}');
const pokemon = JSON.parse(await readFile('data/alert-cards.json', 'utf8')).map(p => ({ ...p, index: indexCards(p.cards) }));
const groups = []; for (let i = 0; i < pokemon.length; i += 9) groups.push(pokemon.slice(i, i + 9));
const sellers = (process.env.SELLERS ?? '').split(',').map(s => s.trim().replace(/^@/, '')).filter(Boolean);

const tr = await fetch('https://api.ebay.com/identity/v1/oauth2/token', { method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(`${process.env.EBAY_CLIENT_ID}:${process.env.EBAY_CLIENT_SECRET}`).toString('base64'), 'User-Agent': UA },
  body: 'grant_type=client_credentials&scope=' + encodeURIComponent('https://api.ebay.com/oauth/api_scope') });
const tok = (await tr.json()).access_token;
let calls = 0;
async function search(params, pages = 1) {
  let url = `${API}/item_summary/search?${new URLSearchParams({ limit: '200', ...params })}`;
  const items = []; let total = null, status = 200, err = null;
  for (let p = 0; url && p < pages; p++) {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${tok}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_CA',
      'X-EBAY-C-ENDUSERCTX': 'contextualLocation=' + encodeURIComponent('country=CA'), 'User-Agent': UA } });
    calls++;
    const d = await r.json().catch(() => ({}));
    status = r.status;
    if (!r.ok) { err = d.errors?.[0]?.errorId ?? '?'; break; }
    total ??= d.total ?? 0;
    items.push(...(d.itemSummaries ?? []));
    url = d.next ?? null;
    await sleep(400);
  }
  return { items, total, status, err };
}
const q = g => `(${g.map(p => p.n).join(',')})`;
const filt = s => `sellers:{${s}},buyingOptions:{FIXED_PRICE|AUCTION}`;

for (const [n, typed] of sellers.entries()) {
  console.log(`\n=== Vendeur ${n + 1} ===`);
  console.log(`Nom tapé : ${typed.length} caractères${/\s/.test(typed) ? ', avec des espaces (nom affiché de la boutique ?)' : ''}${/[A-Z]/.test(typed) ? ', avec des majuscules' : ''}`);
  // The usual user ID spellings of a name typed with spaces; the first that eBay knows is used below.
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const cands = [['tel que tapé sans espaces', typed.replace(/\s+/g, '')], ['minuscules collées', words.join('')], ['avec tirets', words.join('-')],
    ['avec soulignés', words.join('_')], ['avec points', words.join('.')]].filter(([, c], i, a) => a.findIndex(x => x[1] === c) === i);
  let raw = cands[0][1], found = false;
  for (const [label, c] of cands) {
    const r = await search({ q: 'pokemon', filter: filt(c) });
    // eBay ignores an unknown seller in the filter (it then returns everybody's listings): count the listings that are
    // really this seller's (seller.username).
    const own = r.items.filter(it => (it.seller?.username ?? '').toLowerCase() === c.toLowerCase()).length;
    console.log(`  orthographe « ${label} » : ${r.total ?? 'erreur HTTP ' + r.status + ' ' + r.err} annonces « pokemon », dont ${own}/${r.items.length} vraiment à ce vendeur`);
    if (own > 0 && !found) { raw = c; found = true; }
  }
  for (const [label, name] of [['tel que tapé', raw], ['en minuscules', raw.toLowerCase()]]) {
    if (label === 'en minuscules' && name === raw) continue;
    const all = await search({ q: 'pokemon', filter: filt(name) });
    const cat = await search({ q: 'pokemon', category_ids: '183454', filter: filt(name) });
    console.log(`[${label}] « pokemon » chez lui : ${all.total ?? 'erreur HTTP ' + all.status + ' ' + all.err} annonces toutes catégories, ${cat.total ?? 'erreur'} dans la catégorie 183454`);
    if (all.items.length) {
      const cats = {}; for (const it of all.items) { const c = it.categories?.[0]?.categoryId ?? '?'; cats[c] = (cats[c] ?? 0) + 1; }
      const ctry = {}; for (const it of all.items) { const c = it.itemLocation?.country ?? '?'; ctry[c] = (ctry[c] ?? 0) + 1; }
      console.log(`  catégories (200 premières) : ${Object.entries(cats).map(([k, v]) => k + ' ×' + v).join(', ')} · pays : ${Object.entries(ctry).map(([k, v]) => k + ' ×' + v).join(', ')}`);
    }
  }
  // What the corrected Worker does: lower case, category 183454, every group once, then next pages, 12 calls in all.
  const got = [], queue = groups.map(g => ({ g, page: 0, more: true }));
  let used = 0;
  for (let round = 0; queue.some(x => x.more) && used < 12; round++) for (const x of queue) {
    if (!x.more || used >= 12) continue;
    const r = await search({ q: q(x.g), category_ids: '183454', filter: filt(raw.toLowerCase()), offset: String(200 * x.page) }); used++; x.page++;
    if (round === 0) console.log(`  Worker : groupe ${groups.indexOf(x.g) + 1}/${groups.length} : ${r.err ? `ERREUR HTTP ${r.status} (${r.err})` : `${r.total} annonces chez eBay`}`);
    got.push(...r.items.map(it => ({ it, g: x.g })));
    x.more = !r.err && r.total > 200 * x.page;
  }
  console.log(`  Worker : ${used} appels${queue.some(x => x.more) ? ', il en resterait à lire (plafond)' : ', tout lu'}`);
  // Same, with the name in lower case and no category, all pages (up to 10 per group), to see what is missed.
  const wide = [];
  for (const g of groups) { const r = await search({ q: q(g), filter: filt(raw.toLowerCase()) }, 10); wide.push(...r.items.map(it => ({ it, g }))); }
  for (const [label, list] of [['Worker corrigé, catégorie 183454', got], ['minuscules, sans catégorie, toutes les pages', wide]]) {
    const st = { lues: 0, exclues: 0, sansNom: 0, sansCarte: 0, probables: 0, sures: 0, pasManquante: 0, gardees: 0 };
    const ids = new Set();
    for (const { it, g } of list) {
      const id = it.itemId; if (ids.has(id)) continue; ids.add(id);
      st.lues++;
      const t = it.title ?? '';
      if (excluded(t)) { st.exclues++; continue; }
      const low = t.toLowerCase();
      const ps = g.filter(p => low.includes(p.n.toLowerCase()));
      if (!ps.length) { st.sansNom++; continue; }
      let m = null; for (const p of ps) if ((m = matchCard(t, p.n, p.index))) break;
      if (!m) { st.sansCarte++; continue; }
      if (m.q === 'S') st.sures++; else st.probables++;
      if (!missing.cards?.[m.id]) { st.pasManquante++; continue; }
      st.gardees++;
    }
    console.log(`  [${label}] lues ${st.lues} → exclues (lot, proxy…) ${st.exclues} · sans nom de Pokémon suivi ${st.sansNom} · carte non reconnue ${st.sansCarte} · reconnues ${st.sures} sûres + ${st.probables} probables · carte sans version manquante ${st.pasManquante} · GARDÉES ${st.gardees}`);
  }
}
console.log(`\nAppels eBay pour ce diagnostic : ${calls}. Cartes synchronisées depuis l'app : ${Object.keys(missing.cards ?? {}).length}.`);
