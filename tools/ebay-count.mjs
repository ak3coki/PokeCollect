// By hand (.github/workflows/ebay-count.yml): number of eBay results of a few searches (Browse API, EBAY_CA,
// items located in Canada, category 183454), and how many of the first 200 titles name one of the expected
// Pokémon (the rest = other Pokémon's cards). Numbers only in the log: no title, price or seller.
// QUERIES = JSON [{ l: 'label', q: 'search', n: ['Pokémon', ...] }] (at most 20).
const UA = 'PokeCollect-personal/1.0 (personal card collection tracker)';
const list = JSON.parse(process.env.QUERIES || '[]').slice(0, 20);
const id = process.env.EBAY_CLIENT_ID, secret = process.env.EBAY_CLIENT_SECRET;
if (!id || !secret) { console.log('Clés eBay absentes.'); process.exit(0); }
const t = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'), 'User-Agent': UA },
  body: 'grant_type=client_credentials&scope=' + encodeURIComponent('https://api.ebay.com/oauth/api_scope'),
}).then(r => r.json());
if (!t.access_token) { console.log('Jeton refusé.'); process.exit(1); }
let calls = 1;
for (const x of list) {
  const p = new URLSearchParams({ q: x.q, category_ids: '183454', limit: '200', filter: 'itemLocationCountry:CA' });
  const r = await fetch(`https://api.ebay.com/buy/browse/v1/item_summary/search?${p}`, {
    headers: { Authorization: `Bearer ${t.access_token}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_CA', 'User-Agent': UA } });
  calls++;
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { console.log(`${x.l} : HTTP ${r.status}`); continue; }
  const re = new RegExp('(' + (x.n ?? []).map(s => s.replace(/[^\w ]/g, '.')).join('|') + ')', 'i');
  const items = d.itemSummaries ?? [], good = items.filter(i => re.test(i.title ?? '')).length;
  console.log(`${x.l} : ${d.total ?? 0} résultats · ${good}/${items.length} premiers titres avec un des Pokémon attendus`);
  await new Promise(res => setTimeout(res, 1000));
}
console.log(`Appels eBay : ${calls}`);
