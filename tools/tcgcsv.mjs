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
import { normSet, signature, displayName } from '../js/bulba-parse.js';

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
const prices = (rows, pid) => rows.filter(r => r.productId === pid && (r.marketPrice ?? r.midPrice) != null)
  .map(r => [r.subTypeName, Math.round((r.marketPrice ?? r.midPrice) * 100) / 100]);

// ---- Main ----
await mkdir('data/tcgcsv', { recursive: true });
const groupData = new Map();
for (const [gid] of setOfGroup) groupData.set(gid, await readGroup(gid));
const groupName = Object.fromEntries(groups.map(g => [g.groupId, g.name]));

for (const dexId of ids) {
  const name = nameOf(dexId), matches = nameMatcher(name);
  // Cards of the Pokémon as the app sees them: TCGdex (by Pokédex number and by name) + Bulbapedia catalogue.
  const [byDex, byName] = [await tcgdex(`cards?dexId=eq:${dexId}`), await tcgdex(`cards?name=${encodeURIComponent(name)}`)];
  const cards = new Map();
  const add = (id, localId) => { const setId = id.slice(0, -(localId.length + 1)); if (known[setId]) cards.set(id, { id, localId, setId }); };
  for (const c of byDex) add(c.id, c.localId);
  for (const c of byName) if (matches(c.name)) add(c.id, c.localId);
  for (const e of (await json(`data/bulba/${dexId}.json`, { cards: [] })).cards) if (e.card) add(e.card.id, e.card.localId);

  const out = {}, toCheck = [];
  const entry = id => out[id] ??= { base: {}, versions: [] };
  const check = (p, gid, reason) => toCheck.push({ product: p.name, group: groupName[gid], number: numberOf(p), reason });
  const numberOf = p => p.extendedData?.find(e => e.name === 'Number')?.value ?? null;

  for (const [gid, setId] of setOfGroup) {
    const { products, prices: rows } = groupData.get(gid);
    // Name outside brackets ("Ditto - 37/113 (Charmander)" is a Ditto card).
    const mine = products.filter(p => numberOf(p) && matches(p.name.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')));
    // Products of the same number in a known set: one base card + versions with a clear name.
    const byNum = new Map();
    for (const p of mine) { const k = num0(numberOf(p).split('/')[0]); (byNum.get(k) ?? byNum.set(k, []).get(k)).push(p); }
    for (const [num, list] of byNum) {
      let cardId = null, special = !setId;
      if (setId) { // one TCGdex set, or several for a two-deck trainer kit
        const sets = [setId].flat();
        const cs = [...cards.values()].filter(c => sets.includes(c.setId) && num0(c.localId) === num);
        if (cs.length !== 1) { for (const p of list) check(p, gid, cs.length ? `Plusieurs cartes possibles (${cs.map(c => c.id).join(', ')})` : `Aucune carte ${sets.join('/')} #${num} pour ce Pokémon dans TCGdex`); continue; }
        cardId = cs[0].id;
      } else {
        // Special group: number + set size must point to a single card of this Pokémon.
        const total = numberOf(list[0]).split('/')[1];
        const cands = [...cards.values()].filter(c => num0(c.localId) === num
          && (total ? String(officialOf[c.setId]) === String(Number(total)) || num0(total) === num0(String(officialOf[c.setId])) : /^[A-Z]/.test(num)));
        if (cands.length !== 1) {
          for (const p of list) check(p, gid, cands.length ? `Plusieurs cartes possibles (${cands.map(c => c.id).join(', ')})`
            : total ? `Aucune carte #${num} dans un set de ${Number(total)} cartes` : 'Numéro sans taille de set : impossible de savoir de quel set il s’agit');
          continue;
        }
        cardId = cands[0].id;
      }
      const e = entry(cardId);
      // Base card: the only product without any extra name, else the only one whose extra is not a known version.
      const bare = list.filter(p => !extraOf(p));
      const plain = bare.length === 1 ? bare : list.filter(p => !extraOf(p) || (!special && !signature(extraOf(p))));
      // Several unnamed products, each sold in one different finish (e.g. Holofoil "EX Deck Tin" and Normal
      // "Target Promo"): they are the standard versions of the card.
      const finishes = plain.map(p => prices(rows, p.productId));
      const split = !special && plain.length > 1 && finishes.every(ps => ps.length === 1 && SUB[ps[0][0]])
        && new Set(finishes.map(ps => SUB[ps[0][0]])).size === plain.length;
      for (const p of list) {
        const extra = extraOf(p), ps = prices(rows, p.productId);
        const isBase = !special && (list.length === 1 || (plain.length === 1 && plain[0] === p) || (split && plain.includes(p)));
        if (isBase) { // the set card itself: prices per standard version
          for (const [sub, v] of ps) if (SUB[sub]) e.base[SUB[sub]] ??= v;
          e.product = p.productId;
          continue;
        }
        // Special groups whose name is the version itself ("Jumbo Cards", "Battle Academy", "Prize Pack…").
        const g = groupName[gid];
        const label = !special ? extra : /world championship deck/i.test(g) ? `World Championships Deck ${extra}`
          : /battle academy|jumbo|prize pack|shadowless/i.test(g) ? `${g} ${extra}`.trim() : extra || g;
        const sig = /world championship/i.test(groupName[gid]) ? 'wcd?' : signature(label);
        if (!sig) { check(p, gid, `Version pas claire (« ${label} ») pour ${cardId}`); continue; }
        const v = { sig, name: sig === 'wcd?' ? label : displayName(label), p: p.productId };
        if (ps.length) { v.price = ps[0][1]; v.sub = ps[0][0]; if (ps.length > 1) v.subs = Object.fromEntries(ps); }
        if (sig === 'wcd?') v.player = (extra.match(/\(([^)]*)\)/)?.[1] ?? extra.replace(/^\d{4}\s*/, '')).trim();
        e.versions.push(v);
      }
    }
  }
  const file = { dexId, name, source: 'TCGplayer via tcgcsv.com', updated: new Date(updated.replace(/([+-]\d\d)(\d\d)$/, '$1:$2')).toISOString(), cards: out, toCheck };
  await writeFile(`data/tcgcsv/${dexId}.json`, JSON.stringify(file));
  const nv = Object.values(out).reduce((n, e) => n + e.versions.length, 0);
  console.log(`${name}: ${Object.keys(out).length} cartes reliées, ${nv} versions spéciales, ${toCheck.length} à vérifier`);
}
await writeFile('data/tcgcsv/meta.json', JSON.stringify({ updated, ids: [...new Set([...(meta.updated === updated ? meta.ids ?? [] : []), ...ids])] }));
} // end of build (skipped when already up to date)
