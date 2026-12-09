// Session shopping: eBay searches with two OR groups, the Pokémon names AND the card numbers,
// "(Chikorita,Cyndaquil) (5/214,005/214,39/214) reverse", so a card of another Pokémon with the same set total
// (Lost Thunder and Unbroken Bonds both /214) does not come up. Long lists are cut into several searches no
// longer than `max` characters; the zero-padded spelling ("005/214") is added while the length allows.
// No import: tested in node (tests/session.test.mjs).

// "5/214" -> "005/214" (total's digit count), null when it is already written that way or not a number/total.
export function padded(n) {
  const m = /^(\d+)\/(\d+)$/.exec(n);
  if (!m || m[2].length < 3) return null; // SM-era "4/70": no zero form
  const p = m[1].padStart(m[2].length, '0');
  return p === m[1] ? null : `${p}/${m[2]}`;
}

const group = list => list.length === 1 ? list[0] : `(${list.join(',')})`;
export const buildQuery = (names, numbers, kw = '') => [group(names), group(numbers), kw].filter(Boolean).join(' ');

// cards: [{ name, number }] (same order as wanted, best grouped by Pokémon). -> ['query', ...]
export function sessionQueries(cards, max = 100, kw = '') {
  const out = [];
  let names = [], nums = [];
  const flush = () => {
    if (!nums.length) return;
    const all = [...nums];
    // Zero-padded spellings, one by one while the search stays short enough.
    for (const n of nums) {
      const p = padded(n);
      if (!p || all.includes(p)) continue;
      const next = [...all]; next.splice(next.indexOf(n) + 1, 0, p);
      if (buildQuery(names, next, kw).length <= max) all.splice(0, all.length, ...next);
    }
    out.push(buildQuery(names, all, kw));
    names = []; nums = [];
  };
  for (const c of cards) {
    if (!c.number) continue;
    const n2 = names.includes(c.name) ? names : [...names, c.name];
    const m2 = nums.includes(c.number) ? nums : [...nums, c.number];
    if (nums.length && buildQuery(n2, m2, kw).length > max) {
      flush();
      names = [c.name]; nums = [c.number];
    } else { names = n2; nums = m2; }
  }
  flush();
  return out;
}

// eBay search page (category Pokémon singles). opts: { canada, bin, sold }
export function sessionUrl(query, { canada = true, bin = false, sold = false } = {}) {
  const p = new URLSearchParams({ _nkw: query, _sacat: '183454' });
  if (canada) { p.set('LH_LocatedIn', '1'); p.set('_salic', '2'); }
  if (bin) p.set('LH_BIN', '1');
  if (sold) { p.set('LH_Sold', '1'); p.set('LH_Complete', '1'); }
  return `https://www.ebay.ca/sch/i.html?${p}`;
}

const FINISH = /\b(reverse|holo(foil)?|cosmos|cracked|ice|mirror|galaxy|sheen|swirl|energy|pok[ée]\s?ball|master\s?ball|ball|foil|non|confetti|sparkle|crosshatch|starlight|line|pattern)\b|[()·:,\-]/gi;

// Version type(s) of a version: normal, holo, reverse, cosmos, first, stamp (stamps, promos), fastfood.
export function versionTypes(v) {
  const k = v.key, l = v.label ?? '', t = new Set();
  if (k === 'normal') t.add('normal');
  else if (k === 'holo') t.add('holo');
  else if (k === 'reverse') t.add('reverse');
  else if (k === 'firstEdition') t.add('first');
  else if (k === 'wPromo') t.add('stamp');
  if (v.custom) {
    if (/mcdonald|burger king|general mills|happy meal/i.test(l)) t.add('fastfood');
    else if (/1st edition|first edition/i.test(l)) t.add('first');
    else {
      if (/cosmos/i.test(l)) t.add('cosmos');
      if (/reverse/i.test(l)) t.add('reverse');
      // Anything else than finish words (League, Staff, Prerelease, tampon du set, Toys "R" Us…) = stamp / promo.
      if (/[a-z0-9]{2,}/i.test(l.replace(FINISH, ' '))) t.add('stamp');
      if (!t.size) t.add(/holo/i.test(l) ? 'holo' : 'normal');
    }
  }
  return [...t];
}

// Word added to the eBay search when one version type is filtered.
export const TYPE_WORD = { reverse: 'reverse', first: '1st edition', cosmos: 'cosmos' };
