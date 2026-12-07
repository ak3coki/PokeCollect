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
const sellers = (process.env.SELLERS ?? '').split(',').map(s => s.trim().replace(/^@/, '').replace(/\s+/g, '')).filter(Boolean);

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

for (const [n, raw] of sellers.entries()) {
  console.log(`\n=== Vendeur ${n + 1} ===`);
  console.log(`Nom tapé : ${raw.length} caractères, ${/[A-Z]/.test(raw) ? 'contient des majuscules' : 'tout en minuscules'}${/[^\w.\-*]/.test(raw) ? ', caractères refusés par le Worker' : ''}`);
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
  // Exactly what the Worker does (as typed, category 183454, at most 5 calls in all, groups in order).
  let used = 0; const got = [];
  for (const [gi, g] of groups.entries()) {
    if (used >= 5) { console.log(`  Worker : groupe ${gi + 1}/${groups.length} jamais cherché (plafond de 5 appels atteint)`); continue; }
    const before = calls;
    const r = await search({ q: q(g), category_ids: '183454', filter: filt(raw) }, 5 - used);
    used += calls - before;
    console.log(`  Worker : groupe ${gi + 1}/${groups.length} : ${r.err ? `ERREUR HTTP ${r.status} (${r.err}), affichée comme « aucune annonce »` : `${r.total} annonces chez eBay, ${r.items.length} lues`}`);
    got.push(...r.items.map(it => ({ it, g })));
  }
  // Same, with the name in lower case and no category, all pages (up to 10 per group), to see what is missed.
  const wide = [];
  for (const g of groups) { const r = await search({ q: q(g), filter: filt(raw.toLowerCase()) }, 10); wide.push(...r.items.map(it => ({ it, g }))); }
  for (const [label, list] of [['Worker actuel', got], ['minuscules, sans catégorie, toutes les pages', wide]]) {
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
