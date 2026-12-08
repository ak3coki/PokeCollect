// TCGplayer catalogue and prices (tcgcsv.com) -> data/tcgcsv/<dexId>.json for the tracked Pokémon.
// Usage: node tools/tcgcsv.mjs [255 …] [--force]     (no ids = data/tracked.json)
// Runs daily in GitHub Actions; the app only reads the JSON files (tcgcsv must not be called from apps).
//
// No guessing: a product is tied to a card only when
//   - its group is a known set (data/tcgcsv-sets.json or same name as a TCGdex set) and the number matches, or
//   - (special groups: Miscellaneous, League & Championship…) its number AND set size point to exactly one
//     card of this Pokémon (e.g. "69/106" -> EX Emerald #69, the only Torchic #69 in a 106-card set).
// The version comes from the product name ("(Wizard World Chicago)", "[Staff]"…). Unclear -> "toCheck".
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { syncTcgcsv, readGroup, lastUpdated } from './tcgcsv-fetch.mjs';
import { wantedKeys, addPoint, priceOfRow } from './history.mjs';
import { normSet, signature, holoSig, displayName, setVersionAliases, isPromoOrigin, isPromoSet, ownSetStamp } from '../js/bulba-parse.js';
import { splitFirst } from '../js/version-rules.js';
setVersionAliases(JSON.parse(await readFile('data/version-aliases.json', 'utf8')));

const force = process.argv.includes('--force');
const json = async (f, dflt) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch (e) { if (dflt !== undefined) return dflt; throw e; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function tcgdex(path) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`https://api.tcgdex.net/v2/en/${path}`, { signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error(r.status);
      return await r.json();
    } catch (e) { if (i > 5) throw e; await sleep(3000); }
  }
}

// ---- Which Pokémon ----
let ids = process.argv.slice(2).filter(a => /^\d+$/.test(a)).map(Number);
if (!ids.length) ids = await json('data/tracked.json');
const pokemon = await json('data/pokemon.json');
const nameOf = id => pokemon.find(p => p[0] === id)[1];

// ---- Download (skipped when tcgcsv has not changed since the last run) ----
const meta = await json('data/tcgcsv/meta.json', {});
// Checked before downloading anything: nothing new at tcgcsv = no request beyond last-updated.txt.
if (!force && meta.updated === await lastUpdated() && ids.every(id => meta.ids?.includes(id))) {
  console.log('data/tcgcsv already built from this tcgcsv update.');
} else {
const { updated, groups } = await syncTcgcsv();

// ---- Groups -> TCGdex sets ----
const known = await json('data/sets.json');
const tdSets = (await tcgdex('sets')).filter(s => known[s.id]);
const manualSets = await json('data/tcgcsv-sets.json', {});
const manualLinks = (await json('data/manual-links.json', {})).tcgplayer ?? {};
const SKIP_GROUP = /JP Exclusive|Southeast Asia|Japanese|Chinese|Korean/i; // non-English cards
function groupSet(g) {
  if (g.name in manualSets) return manualSets[g.name]; // null = special group on purpose
  let n = g.name.replace(/^(?:SWSH|SV|SM|XY|ME|BW|DP|HGSS|MEE|SVE)\d*[a-z]?\s*[:-]\s*/i, '')
    .replace(/^McDonald's Promos (\d{4})$/i, "McDonald's Collection $1").replace(/ Base Set$/i, '');
  const m = tdSets.filter(s => normSet(s.name) === normSet(n));
  return m.length === 1 ? m[0].id : null;
}
const setOfGroup = new Map(groups.filter(g => !SKIP_GROUP.test(g.name)).map(g => [g.groupId, groupSet(g)]));
const officialOf = Object.fromEntries(tdSets.map(s => [s.id, s.cardCount?.official ?? s.cardCount?.total]));
const setNameOf = Object.fromEntries(tdSets.map(s => [s.id, s.name]));
const publishedOf = Object.fromEntries(groups.map(g => [g.groupId, g.publishedOn?.slice(0, 10)]));

// ---- Product helpers ----
const SUB = { 'Normal': 'normal', 'Holofoil': 'holo', 'Reverse Holofoil': 'reverse', 'Unlimited Holofoil': 'holo',
  'Unlimited': 'normal', '1st Edition Holofoil': 'firstEdition', '1st Edition Normal': 'firstEdition', '1st Edition': 'firstEdition' };
const num0 = s => String(s ?? '').toUpperCase().replace(/\d+/g, d => String(Number(d)));
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = n => new RegExp(`(^|[^\\p{L}])${esc(n)}($|[^\\p{L}\\d])`, 'iu');
function nameMatcher(name) {
  const re = wordRe(name);
  const longer = pokemon.map(p => p[1]).filter(n => n !== name && n.length > name.length && re.test(n));
  return s => { let t = s; for (const l of longer) t = t.replace(wordRe(l), ' '); return re.test(t); };
}
// "Torchic - 12/111 (City Championships) [Staff]" -> "City Championships Staff" (numbers/codes dropped)
function extraOf(product, pokeName) {
  const parts = [...product.name.matchAll(/\(([^)]*)\)|\[([^\]]*)\]/g)].map(m => (m[1] ?? m[2]).trim())
    .filter(t => !/^[A-Z]{0,4}\d+[a-z]?(\/[A-Z]{0,4}\d+)?$/i.test(t)); // "(25)", "(XY37)" only disambiguate
  return parts.join(' ').trim();
}
// Standard version prices of a product; ref keeps which product/finish it came from (price history: data/history/).
function setBase(e, ps, pid) {
  for (const [sub, v] of ps) if (SUB[sub] && e.base[SUB[sub]] == null) { e.base[SUB[sub]] = v; (e.ref ??= {})[SUB[sub]] = `${pid}|${sub}`; }
}
const prices = (rows, pid) => rows.filter(r => r.productId === pid && (r.marketPrice ?? r.midPrice) != null)
  .map(r => [r.subTypeName, Math.round((r.marketPrice ?? r.midPrice) * 100) / 100]);

// ---- Main ----
await mkdir('data/tcgcsv', { recursive: true });
const groupData = new Map();
for (const [gid] of setOfGroup) groupData.set(gid, await readGroup(gid));
const groupName = Object.fromEntries(groups.map(g => [g.groupId, g.name]));
// TCGplayer Mass Entry line of a product: "Torchic - 73/109 [RS] 73/109" (name [set code] number).
const abbrOf = Object.fromEntries(groups.map(g => [g.groupId, g.abbreviation]));
const massOf = (p, gid) => [p.name.replace(/\[([^\]]*)\]/g, '($1)'), abbrOf[gid] ? `[${abbrOf[gid]}]` : '', p.extendedData?.find(x => x.name === 'Number')?.value ?? ''].filter(Boolean).join(' ');

for (const dexId of ids) {
  const name = nameOf(dexId), matches = nameMatcher(name);
  // Cards of the Pokémon as the app sees them: TCGdex (by Pokédex number and by name) + Bulbapedia catalogue.
  const [byDex, byName] = [await tcgdex(`cards?dexId=eq:${dexId}`), await tcgdex(`cards?name=${encodeURIComponent(name)}`)];
  const cards = new Map();
  const add = (id, localId) => { const setId = id.slice(0, -(localId.length + 1)); if (known[setId]) cards.set(id, { id, localId, setId }); };
  for (const c of byDex) add(c.id, c.localId);
  for (const c of byName) if (matches(c.name)) add(c.id, c.localId);
  const bcat = await json(`data/bulba/${dexId}.json`, { cards: [] });
  for (const e of bcat.cards) if (e.card) add(e.card.id, e.card.localId);
  const bulbaVersions = id => bcat.cards.find(e => e.tcgdexId === id)?.versions ?? [];

  const out = {}, toCheck = [];
  const entry = id => out[id] ??= { base: {}, versions: [] };
  const numberOf = p => p.extendedData?.find(e => e.name === 'Number')?.value ?? null;
  // To-check items keep what the app needs to resolve them (cross-confirmation, "C'est la même que…").
  const check = (p, gid, rows, reason, extra) => toCheck.push({ product: p.name, productId: p.productId, group: groupName[gid], extra: extraOf(p),
    number: numberOf(p), image: p.imageUrl ?? null, published: publishedOf[gid] ?? null,
    prices: Object.fromEntries(prices(rows, p.productId)), reason, ...extra });
  // Number + set size -> the cards of this Pokémon it can be ("69/106" -> EX Emerald #69).
  const bySize = (num, total) => [...cards.values()].filter(c => num0(c.localId) === num && (total
    ? String(officialOf[c.setId]) === String(Number(total)) || num0(total) === num0(String(officialOf[c.setId]))
    : /^[A-Z]/.test(num)));

  for (const [gid, setId] of setOfGroup) {
    const { products, prices: rows } = groupData.get(gid);
    const g = groupName[gid];
    // Name outside brackets ("Ditto - 37/113 (Charmander)" is a Ditto card).
    let mine = products.filter(p => /\d/.test(numberOf(p) ?? '') && matches(p.name.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')));
    // Checked by hand (data/manual-links.json): straight to their card.
    for (const p of mine.filter(p => manualLinks[p.productId] && cards.has(manualLinks[p.productId].cardId))) {
      const m = manualLinks[p.productId], ps = prices(rows, p.productId), e = entry(m.cardId);
      if (m.base) { setBase(e, ps, p.productId); continue; }
      const v = m.wcd ? { sig: 'wcd?', name: `World Championships Deck ${m.wcd}`, player: m.wcd, p: p.productId }
        : { sig: signature(m.label), name: m.label.startsWith('Deck : ') ? m.label : displayName(m.label), p: p.productId };
      if (ps.length) { v.price = ps[0][1]; v.sub = ps[0][0]; }
      e.versions.push(v);
    }
    mine = mine.filter(p => !(manualLinks[p.productId] && cards.has(manualLinks[p.productId].cardId)));
    // Products grouped by number AND set size ("1/73" and "001/165" are different cards).
    const byNum = new Map();
    for (const p of mine) {
      // The name's "93/130" wins when the Number field says something else ("093/100").
      const inName = p.name.match(/\b([A-Z]{0,4}\d+[a-z]?)\/(\d+)\b/);
      const [n, t] = inName && num0(inName[0]) !== num0(numberOf(p)) ? [inName[1], inName[2]] : numberOf(p).split('/');
      const k = `${num0(n)}/${t ? num0(t) : ''}`;
      (byNum.get(k) ?? byNum.set(k, []).get(k)).push(p);
    }
    for (const [key, list] of byNum) {
      const [num, total] = key.split('/');
      let cardId = null, special = !setId;
      if (setId) { // one TCGdex set, or several for a two-deck trainer kit
        const sets = [setId].flat();
        const cs = [...cards.values()].filter(c => sets.includes(c.setId) && num0(c.localId) === num);
        if (cs.length === 1) cardId = cs[0].id;
        else if (cs.length > 1) { for (const p of list) check(p, gid, rows, `Plusieurs cartes possibles (${cs.map(c => c.id).join(', ')})`, { kind: 'ambiguous' }); continue; }
        else {
          // Filed in another set's group (e.g. a Forbidden Light card in "SM Promos"): number + set size.
          const c2 = total ? bySize(num, total) : [];
          if (c2.length !== 1) { for (const p of list) check(p, gid, rows, `Aucune carte ${sets.join('/')} #${num} pour ce Pokémon dans TCGdex`, { kind: 'nocard' }); continue; }
          cardId = c2[0].id; special = true;
        }
      } else {
        const cands = bySize(num, total);
        if (cands.length !== 1) {
          for (const p of list) check(p, gid, rows, cands.length ? `Plusieurs cartes possibles (${cands.map(c => c.id).join(', ')})`
            : total ? `Aucune carte #${num} dans un set de ${total} cartes` : 'Numéro sans taille de set : impossible de savoir de quel set il s’agit',
            { kind: cands.length ? 'ambiguous' : 'nocard' });
          continue;
        }
        cardId = cands[0].id;
      }
      const e = entry(cardId);
      const cardSet = cards.get(cardId).setId, cardSetName = setNameOf[cardSet] ?? '', promo = isPromoSet(cardSet);
      // Version named by a product.
      const labelOf = p => {
        const extra = extraOf(p);
        if (ownSetStamp(extra, cardSetName)) return 'Expansion Stamp';
        if (!special) return extra;
        if (/world championship deck/i.test(g)) return `World Championships Deck ${extra}`;
        if (/battle academy|jumbo|prize pack|shadowless/i.test(g)) return `${g} ${extra}`.trim();
        if (extra && signature(extra)) return extra;
        if (/trainer kit|deck kit/i.test(g)) return `Deck : ${g}`; // deck reprint (excluded by default)
        return `${g} ${extra}`.trim(); // the group may say it: "Burger King Promos [Platinum]"
      };
      // The card itself: in a set group, the product without extra name (or, on a promo, "In-Store Event"…);
      // in a special group, a product naming the card's own set ("Pokemon Futsal" for Pokémon Futsal 2020).
      const ownSet = p => { const x = normSet(extraOf(p)); return x.length > 4 && normSet(cardSetName).startsWith(x); };
      const origin = special ? list.filter(ownSet) : list.filter(p => !extraOf(p) || (promo && isPromoOrigin(extraOf(p))));
      const plain = origin.length || special ? origin : list.filter(p => !signature(labelOf(p)));
      // Several unnamed products, each sold in one different finish (e.g. Holofoil "EX Deck Tin" and Normal
      // "Target Promo"): they are the standard versions of the card.
      const finishes = plain.map(p => prices(rows, p.productId));
      const split = !origin.length && plain.length > 1 && finishes.every(ps => ps.length === 1 && SUB[ps[0][0]])
        && new Set(finishes.map(ps => SUB[ps[0][0]])).size === plain.length;
      for (const p of list) {
        const ps = prices(rows, p.productId);
        const isBase = origin.includes(p) || (!special && (list.length === 1 || (plain.length === 1 && plain[0] === p) || (split && plain.includes(p))));
        if (isBase) { // prices per standard version
          setBase(e, ps, p.productId);
          e.product ??= p.productId;
          e.mass ??= massOf(p, gid);
          continue;
        }
        let label = labelOf(p);
        let sig = /world championship/i.test(g) ? 'wcd?' : signature(label);
        // "… Collection" / "… Chest" product: the card's only Bulbapedia version from a collection or chest
        // (e.g. "Unova Poster Collection" = Tinsel Holo "Black Bolt & White Flare Poster Collection exclusive").
        if (!sig && /collection|chest/i.test(label)) {
          const bv = bulbaVersions(cardId).filter(v => /collection|chest/i.test(v.note));
          if (bv.length === 1) { sig = bv[0].sig; label = bv[0].note; }
        }
        if (!sig) { check(p, gid, rows, `Version pas claire (« ${label} ») pour ${cardId}`, { kind: 'version', cardId, label }); continue; }
        const v = { sig, name: sig === 'wcd?' ? label : displayName(label), p: p.productId, mass: massOf(p, gid), full: holoSig(label) };
        if (ps.length) { v.price = ps[0][1]; v.sub = ps[0][0]; if (ps.length > 1) v.subs = Object.fromEntries(ps); }
        if (sig === 'wcd?') v.player = (extraOf(p).match(/\(([^)]*)\)/)?.[1] ?? extraOf(p).replace(/^\d{4}\s*/, '')).trim();
        e.versions.push(v);
      }
    }
  }
  // 1st Edition and Unlimited prices of one TCGplayer product = two versions (Shadowless / 1st Edition Shadowless).
  // Two products with one signature: the holo pattern tells them apart ("Play! Pokémon" / "Play! Pokémon (Cosmos Holo)").
  for (const e of Object.values(out)) for (const v of e.versions ?? []) {
    if (v.full && v.full !== v.sig && !v.sig.includes(':') && e.versions.some(o => o !== v && o.sig === v.sig)) v.sig = v.full;
  }
  for (const e of Object.values(out)) for (const v of e.versions ?? []) delete v.full;
  for (const e of Object.values(out)) if (e.versions) e.versions = splitFirst(e.versions);
  const file = { dexId, name, source: 'TCGplayer via tcgcsv.com', updated: new Date(updated.replace(/([+-]\d\d)(\d\d)$/, '$1:$2')).toISOString(), cards: out, toCheck };
  await writeFile(`data/tcgcsv/${dexId}.json`, JSON.stringify(file));
  const nv = Object.values(out).reduce((n, e) => n + e.versions.length, 0);
  console.log(`${name}: ${Object.keys(out).length} cartes reliées, ${nv} versions spéciales, ${toCheck.length} à vérifier`);
}
// Today's point of the price history (data/history/), from the prices just downloaded.
{
  const price = new Map();
  for (const { prices: rows } of groupData.values()) for (const r of rows) { const v = priceOfRow(r); if (v != null) price.set(`${r.productId}|${r.subTypeName}`, v); }
  const date = updated.slice(0, 10), n = await addPoint(date, price, await wantedKeys());
  console.log(`Historique : ${n} prix ajoutés pour le ${date}`);
}
await writeFile('data/tcgcsv/meta.json', JSON.stringify({ updated, ids: [...new Set([...(meta.updated === updated ? meta.ids ?? [] : []), ...ids])] }));
} // end of build (skipped when already up to date)
