// Manquantes tab: every missing card/version of my lists, grouped by Pokémon. Works offline
// (saved copy of the cards + local collection), for shops and conventions.
import { getState, updateSettings, isOwned } from './store.js';
import { visibleVersions, tierOfVersion, priceUSD } from './collection.js';
import { loadAllCards, genOf } from './allcards.js';
import { getPokemon } from './data.js';
import { getSetNames, imageUrls } from './api.js';
import { app, setHeader, esc, money, toDisplay, cardImg, artwork } from './ui.js';
import { openCardSheet } from './pokemon-page.js';
import { searchNumber, groupedQueries, ebayUrl, isDistinctive, lengthTestQuery, sellerNameQueries, ebaySellerUrl, tcgMassUrls } from './links.js';
import { alertsReady, sellerSearch } from './alerts.js';

const filters = { tier: 'all', maxPrice: null, gen: 0 };
let live = null; // live seller search: { seller, loading, items, read, error } (in memory only, never saved)
let data = null, setNames = {}, items = [], token = 0, buyOpen = false, copied = '', toggleBound = false;

const opt = (k, d) => getState().settings[k] ?? d;
const pokeName = id => getPokemon(id)?.name ?? '#' + id;
const setOf = c => setNames[c.setId] ?? c.setName ?? c.setId;

export function renderMissing() {
  const t = ++token;
  setHeader('Manquantes', false);
  app.innerHTML = '<div id="mi-top"></div><div id="mi-body"><p class="empty">Chargement des cartes…</p></div>';
  getSetNames().then(n => { setNames = n; if (t === token && data) drawBody(); }).catch(() => {});
  loadAllCards(d => {
    if (t !== token) return;
    data = d;
    if (!document.getElementById('mi-gen')) drawTop();
    drawBody(d.complete ? '' : `Chargement… ${d.done}/${d.total} Pokémon`);
  });
  bind();
}

function drawTop() {
  const gens = [...new Set(data.ids.map(genOf))];
  const { currency } = getState().settings;
  const seg = (name, value, options) => `<div class="seg wide-seg">${options.map(([v, l]) =>
    `<button data-${name}="${v}" class="${String(value) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  document.getElementById('mi-top').innerHTML = `
    <div class="filter-row">${seg('view', opt('missingView', 'icons'), [['icons', 'Icônes'], ['list', 'Liste']])}</div>
    <div class="filter-row">${seg('sort', opt('missingSort', 'pokemon'), [['pokemon', 'Pokémon'], ['price', 'Prix ↑'], ['set', 'Set']])}</div>
    <div class="filter-row">${seg('tier', filters.tier, [['all', 'Tout'], ['core', 'Cœur'], ['rare', 'Rare']])}</div>
    <div class="filter-row">
      <label class="price-max">Prix max
        <input id="mi-max" type="number" inputmode="decimal" min="0" step="1" placeholder="${currency}" value="${filters.maxPrice ?? ''}">
      </label>
      <select id="mi-gen">
        <option value="0">Toutes les générations</option>
        ${gens.map(g => `<option value="${g}" ${filters.gen === g ? 'selected' : ''}>Gen ${g}</option>`).join('')}
      </select>
    </div>`;
}

// Missing versions (each card once, under the first Pokémon of my lists that has it).
function collect() {
  const out = [], seen = new Set();
  for (const dex of data.ids) {
    if (filters.gen && genOf(dex) !== filters.gen) continue;
    for (const card of data.byDex[dex] ?? []) {
      for (const v of visibleVersions(card)) {
        const key = card.id + '|' + v.key;
        if (seen.has(key) || isOwned(card.id, v.key)) continue;
        seen.add(key);
        if (filters.tier !== 'all' && tierOfVersion(card, v) !== filters.tier) continue;
        const price = priceUSD(card, v);
        if (filters.maxPrice != null && price != null && toDisplay(price) > filters.maxPrice) continue;
        out.push({ dex, card, v, price });
      }
    }
  }
  return out;
}

function drawBody(status = '') {
  const body = document.getElementById('mi-body');
  if (!body) return;
  items = collect();
  const sort = opt('missingSort', 'pokemon');
  const offline = !navigator.onLine ? '<p class="muted small">Hors ligne : copie enregistrée sur l’appareil.</p>' : '';
  const info = (status ? `<p class="muted small">${esc(status)}</p>` : '') + offline;
  if (!items.length) { body.innerHTML = info + '<p class="empty">Rien ne manque avec ces filtres 🎉</p>'; return; }
  const total = items.reduce((s, x) => s + (x.price ?? 0), 0), unpriced = items.filter(x => x.price == null).length;
  const summary = `<p class="muted small">${items.length} manquantes · ≈ ${money(total)}${unpriced ? ` + ${unpriced} sans prix` : ''}</p>
    ${navigator.onLine ? '<button class="btn-small" id="mi-offline">Préparer pour hors ligne (images)</button>' : ''}`;
  if (sort === 'pokemon') {
    const groups = new Map();
    for (const x of items) (groups.get(x.dex) ?? groups.set(x.dex, []).get(x.dex)).push(x);
    body.innerHTML = info + summary + buyPanel() + [...groups].map(([dex, list]) => {
      const sum = list.reduce((s, x) => s + (x.price ?? 0), 0);
      return `<section class="mi-group">
        <h2 class="col-group-head"><img src="${artwork(dex)}" alt="" loading="lazy">${esc(pokeName(dex))}
          <span class="muted small">${list.length} manquante${list.length > 1 ? 's' : ''}, ≈ ${money(sum)}</span></h2>
        ${ebayButtons(dex, list)}
        ${render(list, false)}</section>`;
    }).join('');
  } else {
    const sorted = [...items].sort(sort === 'price'
      ? (a, b) => (a.price ?? Infinity) - (b.price ?? Infinity)
      : (a, b) => setOf(a.card).localeCompare(setOf(b.card)) || (parseInt(a.card.localId, 10) || 0) - (parseInt(b.card.localId, 10) || 0));
    body.innerHTML = info + summary + buyPanel() + render(sorted, true);
  }
}

// ---- Buy several cards at once: one eBay seller, or TCGplayer's cart optimizer (cards shown = filters applied) ----
const sellers = () => opt('ebaySellers', []);
const maxLen = () => opt('ebayMaxLen', 100); // longest eBay search that works (length test below)
const TEST_LENGTHS = [100, 200, 300, 400, 500, 700, 1000];
const cleanSeller = s => s.trim().replace(/^@/, '').replace(/\s+/g, '');
function useSeller(name) {
  name = cleanSeller(name);
  if (!name) return;
  updateSettings({ ebaySellers: [name, ...sellers().filter(x => x.toLowerCase() !== name.toLowerCase())].slice(0, 10) });
}
// TCGplayer Mass Entry lines "1 Torchic - 73/109 [RS] 73/109", one per product (from the daily TCGplayer data).
function massLines() {
  const lines = new Set();
  let none = 0;
  for (const x of items) {
    const m = x.v.custom ? x.v.tcg?.mass : x.card.tcg?.mass;
    if (m) lines.add('1 ' + m); else none++;
  }
  return { lines: [...lines], none };
}
const good0 = () => [...new Set(items.map(x => searchNumber(x.card)))].filter(isDistinctive);
function buyPanel() {
  const list = sellers(), cur = list[0];
  const groups = new Map();
  for (const x of items) (groups.get(x.dex) ?? groups.set(x.dex, { name: pokeName(x.dex), numbers: [] }).get(x.dex)).numbers.push(searchNumber(x.card));
  const link = (href, label) => `<a class="buy-link" href="${esc(href)}" target="_blank" rel="noopener">${label}</a>`;
  // One search: one button with the words. Several: the words once, then short "1/9", "2/9"… buttons.
  const parts = (qs, word, cls = '') => qs.length === 1
    ? `<div class="buy-links ${cls}">${link(ebaySellerUrl(qs[0], cur), word)}</div>`
    : `<p class="small mi-parts-head">${word} (${qs.length} recherches) :</p><div class="buy-links mi-parts ${cls}">${qs.map((q, i) => link(ebaySellerUrl(q, cur), `${i + 1}/${qs.length}`)).join('')}</div>`;
  const { lines, none } = massLines(), tcg = tcgMassUrls(lines);
  return `<details class="list-card mi-buy" id="mi-buy" ${buyOpen ? 'open' : ''}>
    <summary>🛒 Acheter plusieurs cartes d’un coup</summary>
    <h3>Chez un vendeur eBay</h3>
    <form class="mi-seller" id="mi-seller-form">
      <input id="mi-seller" type="text" placeholder="Nom du vendeur eBay" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search" value="">
      <button class="btn-small" type="submit">OK</button>
    </form>
    ${list.length ? `<div class="chips mi-sellers">${list.map((n, i) => `<span class="chip ${i === 0 ? 'on' : ''}"><button data-seller="${esc(n)}">${esc(n)}</button><button class="chip-x" data-unseller="${esc(n)}" aria-label="Retirer">×</button></span>`).join('')}</div>` : ''}
    ${cur ? (() => {
      // Main: only my missing numbers, without names (one seller: "69/106" alone is almost always the card).
      const nums = [...new Set(items.map(x => searchNumber(x.card)))];
      const good = nums.filter(isDistinctive);
      const left = new Set(items.filter(x => !isDistinctive(searchNumber(x.card))).map(x => x.card.id)).size;
      const mine = groupedQueries('', good, maxLen()).map(q => q.trim());
      return `<p class="small">Chez <b>${esc(cur)}</b> :</p>
      ${livePanel(cur)}
      ${mine.length ? parts(mine, 'Mes manquantes chez ce vendeur', 'mi-main') : ''}
      <p class="muted small">${good.length} numéro${good.length > 1 ? 's' : ''} recherché${good.length > 1 ? 's' : ''}${left ? ` · ${left} carte${left > 1 ? 's' : ''} sans numéro distinctif (promo « 006 »…) laissée${left > 1 ? 's' : ''} de côté` : ''}.</p>
      <p class="small muted" style="margin-top:8px">Ou tout ce qu’il a de mes Pokémon (y compris celles que j’ai) :</p>
      ${parts(sellerNameQueries([...groups.values()].map(g => g.name), maxLen()), 'Tout de mes Pokémon')}`;
    })()
      : '<p class="muted small">Tape le nom d’un vendeur (sur sa page eBay, sous la photo de l’annonce) : tes cartes manquantes chez lui en une recherche.</p>'}
    <details class="mi-exact"><summary class="small">Longueur des recherches eBay : ${maxLen()} caractères</summary>
      <p class="muted small">Plus c’est long, moins il y a de boutons. Teste dans l’ordre : la recherche finit par le mot FINTEST.
        <b>« Aucun résultat » = la longueur passe.</b> Des cartes s’affichent, ou FINTEST n’est plus dans la recherche = trop long.
        Puis touche « Garder » sur la plus grande qui passe.</p>
      ${TEST_LENGTHS.map(n => `<div class="mi-test"><a class="buy-link" href="${esc(ebayUrl(lengthTestQuery(good0(), n)))}" target="_blank" rel="noopener">Tester ${n}</a>
        <button class="buy-link ${maxLen() === n ? 'on' : ''}" data-maxlen="${n}">${maxLen() === n ? '✓ Gardée' : 'Garder ' + n}</button></div>`).join('')}
    </details>
    <h3>Optimiseur de panier TCGplayer</h3>
    ${lines.length ? `<div class="buy-links">${tcg.map((u, i) => link(u, tcg.length > 1 ? `Ouvrir dans TCGplayer ${i + 1}/${tcg.length}` : `Ouvrir dans TCGplayer (${lines.length})`)).join('')}
        <button class="buy-link" id="mi-copy">${copied || 'Copier la liste'}</button></div>
      ${none ? `<p class="muted small">${none} version${none > 1 ? 's' : ''} sans produit TCGplayer connu : pas dans la liste.</p>` : ''}
      <p class="muted small">La finition (reverse, holo, 1st edition) se choisit dans le panier TCGplayer.</p>`
      : '<p class="muted small">Aucune de ces cartes n’a de produit TCGplayer connu pour l’instant.</p>'}
  </details>`;
}
// Live search by my Worker: this seller's listings of my missing versions (eBay data shown now, never stored).
function livePanel(cur) {
  if (!alertsReady()) return '<p class="muted small">Recherche en direct : entre l’adresse et le code du Worker dans Réglages.</p>';
  const again = live?.seller === cur && !live.loading;
  const btn = `<div class="buy-links"><button class="buy-link mi-main" id="mi-live">${again ? 'Relancer la recherche en direct' : 'Ses annonces de mes manquantes (en direct)'}</button></div>`;
  if (!live || live.seller !== cur) return btn;
  if (live.loading) return '<p class="muted small">Recherche chez eBay…</p>';
  if (live.error) return btn + `<p class="small">✗ ${esc(live.error)}</p>`;
  const rate = getState().settings.usdToCad, cad = x => money(x / rate); // money() takes USD
  const byId = new Map(items.map(x => [x.card.id, x.card]));
  const rows = live.items.filter(x => byId.has(x.card)).sort((a, b) => (a.diff ?? 999) - (b.diff ?? 999));
  const row = x => {
    const c = byId.get(x.card);
    const cond = x.k ? `${x.k} · ${x.ks === 'a' ? 'eBay' : 'titre'}` : 'État non précisé';
    const cmp = x.suspect ? '<span class="tag li-suspect">Écart suspect, à vérifier</span>'
      : x.diff == null ? '<span class="muted">Pas de prix TCGplayer</span>'
      : `${x.deal ? '<span class="tag li-deal">Bonne affaire</span> ' : ''}<span class="muted">${x.diff <= 0 ? Math.round(-x.diff) + ' % sous' : Math.round(x.diff) + ' % au-dessus de'} ${cad(x.ref)} (prix ajusté)</span>`;
    return `<a class="mi-live-row" href="https://www.ebay.ca/itm/${encodeURIComponent(x.id)}" target="_blank" rel="noopener">
      ${x.img ? `<img src="${esc(x.img)}" alt="" loading="lazy">` : ''}
      <span><b>${esc(c.name)} ${esc(c.localId)}</b> · ${esc(x.label)}<br>
      <span class="small">${cad(x.total)}${x.shipKnown ? ' livré' : ' + livraison ?'} · ${cond}${x.auction ? ' · Enchère' : x.offer ? ' · Offre possible' : ''}</span><br>
      <span class="small">${cmp}</span></span></a>`;
  };
  return btn + `<p class="muted small">${live.read} annonces lues chez lui · ${rows.length} de mes versions manquantes${rows.length ? ' (meilleur écart en premier)' : ''}.</p>` + rows.map(row).join('');
}
async function runLive(cur) {
  live = { seller: cur, loading: true };
  drawBody();
  try { const d = await sellerSearch(cur); live = { seller: cur, items: d.items, read: d.read }; }
  catch (err) { live = { seller: cur, error: err.message }; }
  drawBody();
}

async function copyList(btn) {
  const { lines } = massLines(), text = lines.join('\n');
  try { await navigator.clipboard.writeText(text); }
  catch {
    const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
    document.execCommand('copy'); t.remove();
  }
  copied = `✓ ${lines.length} cartes copiées`; btn.textContent = copied;
  setTimeout(() => { copied = ''; }, 4000);
}

// eBay Canada searches for the numbers shown (filters applied): "eBay Canada" + "Vendus", or "eBay 1/2"…
export function ebayButtons(dex, list) {
  const qs = groupedQueries(pokeName(dex), list.map(x => searchNumber(x.card)), maxLen());
  const label = (w, i) => qs.length > 1 ? `${w} ${i + 1}/${qs.length}` : w;
  const a = (q, i, sold) => `<a class="buy-link" href="${esc(ebayUrl(q, sold))}" target="_blank" rel="noopener">${label(sold ? 'Vendus' : qs.length > 1 ? 'eBay' : 'eBay Canada', i)}</a>`;
  return `<div class="buy-links mi-ebay">${qs.map((q, i) => a(q, i, false)).join('')}${qs.map((q, i) => a(q, i, true)).join('')}</div>`;
}

function render(list, withPokemon) {
  if (opt('missingView', 'icons') === 'list') {
    return `<div class="mi-list">${list.map(x => `
      <button class="mi-row" data-i="${items.indexOf(x)}">
        <span class="mi-name">${esc(x.card.name)}${withPokemon && !x.card.name.includes(pokeName(x.dex)) ? ` <small class="muted">(${esc(pokeName(x.dex))})</small>` : ''}</span>
        <span class="mi-set muted">${esc(setOf(x.card))} · #${esc(x.card.localId)}</span>
        <span class="mi-v">${esc(x.v.label)}</span>
        <span class="mi-price">${x.price != null ? money(x.price) : '—'}</span>
      </button>`).join('')}</div>`;
  }
  return `<div class="card-grid">${list.map(x => `
    <button class="mi-tile" data-i="${items.indexOf(x)}">
      <div class="card-frame">${cardImg(x.card)}</div>
      <div class="mi-tile-v">${esc(x.v.label)}</div>
      <div class="card-caption">#${esc(x.card.localId)} <span class="card-price">${x.price != null ? money(x.price) : ''}</span></div>
    </button>`).join('')}</div>`;
}

// Loads the pictures of every missing card once, so the offline copy shows them (kept by the service worker).
async function prepareOffline(btn) {
  const urls = [...new Set(items.map(x => imageUrls(x.card, 'low')[0]).filter(Boolean))];
  let done = 0;
  btn.disabled = true;
  const queue = [...urls];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let u; (u = queue.shift());) {
      await new Promise(res => { const i = new Image(); i.onload = i.onerror = res; i.src = u; });
      btn.textContent = `Images… ${++done}/${urls.length}`;
    }
  }));
  btn.textContent = `✓ ${urls.length} images prêtes hors ligne`;
}

function bind() {
  app.onclick = e => {
    if (e.target.id === 'mi-offline') { prepareOffline(e.target); return; }
    if (e.target.id === 'mi-copy') { copyList(e.target); return; }
    if (e.target.id === 'mi-live') { const cur = sellers()[0]; if (cur) runLive(cur); return; }
    if (e.target.dataset.maxlen) { updateSettings({ ebayMaxLen: Number(e.target.dataset.maxlen) }); drawBody(); return; }
    const sb = e.target.closest('[data-seller],[data-unseller]');
    if (sb) {
      if (sb.dataset.seller) useSeller(sb.dataset.seller);
      else updateSettings({ ebaySellers: sellers().filter(x => x !== sb.dataset.unseller) });
      drawBody(); return;
    }
    const it = e.target.closest('[data-i]');
    if (it) { openCardSheet(items[Number(it.dataset.i)].card, () => drawBody()); return; }
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.view) updateSettings({ missingView: b.dataset.view });
    else if (b.dataset.sort) updateSettings({ missingSort: b.dataset.sort });
    else if (b.dataset.tier) filters.tier = b.dataset.tier;
    else return;
    drawTop(); drawBody();
  };
  app.oninput = e => {
    if (e.target.id !== 'mi-max') return;
    const v = parseFloat(e.target.value);
    filters.maxPrice = Number.isFinite(v) ? v : null;
    drawBody();
  };
  app.onchange = e => {
    if (e.target.id === 'mi-gen') { filters.gen = Number(e.target.value); drawBody(); }
  };
  app.onsubmit = e => {
    if (e.target.id !== 'mi-seller-form') return;
    e.preventDefault();
    useSeller(document.getElementById('mi-seller').value);
    drawBody();
  };
  if (!toggleBound) { toggleBound = true; app.addEventListener('toggle', e => { if (e.target.id === 'mi-buy') buyOpen = e.target.open; }, true); }
}
