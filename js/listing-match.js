// eBay listing <-> my cards, without guessing. One module for the Annonces tab (app), the collection Action
// (tools/ebay.mjs) and the Cloudflare Worker (alerts, "chez ce vendeur"). No browser or Node API: only plain JS.
// The caller loads data/version-aliases.json with setVersionAliases() (bulba-parse.js) first.
//  Card    "sure"     : Pokémon name + full number with set size ("69/106", "RC5/RC25", "SV001/SV122"),
//                       or the full promo code ("SM198", "SWSH071", "XY37", "SVP 046", "MEP 056").
//          "probable" : Pokémon name + number without set size, or + exact set name, when that is one card only.
//  Version : nothing special in the title = base version; stamps only when named; reverse only when said.
//  Price   : TCGplayer price of that version x condition % (not said = LP); see assess().
import { tokensOf, signature, reverseTwin } from './bulba-parse.js';

// Titles to drop: lots, fakes, non-English cards, sealed products, accessories, multi-card "pick" listings.
const EXCLUDE = [
  /\blots?\b|\bbundle\b|\bcollection of\b|\bx\s?\d{2,}\b|\b\d{2,}\s?x\b/i,
  /\bproxy\b|\bcustom\b|\borica\b|\bfake\b|\breplica\b|\bunofficial\b|\bfan ?made\b|\bmetal card\b|\bjumbo\b|\boversized?\b|\b24k\b|\bgold (?:plated|foil card)\b/i,
  /japan(?:ese)?|\bjp\b|\bjpn\b|korean|\bkor\b|chinese|\bchn\b|\bthai\b|indonesian|german|deutsch|french|fran[cç]ais|italian|italiano|spanish|espa[nñ]ol|portugu[eê]se?/i,
  /\bsealed\b|\bbooster\b|\betb\b|elite trainer|\bblister\b|\btins?\b(?! promo)|\bbox set\b|\bfactory\b/i,
  /\bsleeves?\b|\bbinder\b|\bplaymat\b|\bsticker\b|\bcoin\b|\bpin\b|\bfigure\b|\bplush\b|\bcode card\b|\bonline code\b|\btcg live\b|\bdigital\b/i,
  /\byou pick\b|\bu pick\b|\bpick (?:your|a|one)\b|\bchoose\b|\bselect (?:your|a)\b|\bcomplete (?:your|set)\b/i,
];
export const excluded = title => EXCLUDE.some(re => re.test(title));

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = s => new RegExp(`(^|[^\\p{L}\\d])${esc(s)}($|[^\\p{L}\\d])`, 'iu');
const fold = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, "'");

// "073/109" -> "73/109", "RC5/RC25" -> "RC5/25", "SV001/SV122" -> "SV1/122", "GG31/GG70" -> "GG31/70".
const numKey = (pre, n, total) => `${(pre ?? '').toUpperCase()}${Number(n)}/${Number(total)}`;
const FULL = /(?:^|[^a-z\d])(RC|SV|GG|TG|H)?0*(\d{1,3})[a-z]?\s*\/\s*(?:RC|SV|GG|TG|H)?0*(\d{1,3})(?![\d])/gi;
const PROMO = { smp: 'SM', swshp: 'SWSH', xyp: 'XY', bwp: 'BW', dpp: 'DP', hgssp: 'HGSS', svp: 'SVP', mep: 'MEP' };

// Index of one Pokémon's cards (data/bulba/<dexId>.json "cards").
export function indexCards(cards) {
  return cards.filter(c => c.tcgdexId && c.num).map(c => {
    const setId = c.card?.setId ?? c.tcgdexId.replace(/-[^-]+$/, '');
    const m = String(c.num).match(/^([A-Z]+)?0*(\d+)[a-z]?\/(?:[A-Z]+)?0*(\d+)/);
    const full = m ? numKey(m[1], m[2], m[3]) : null;
    let promo = null;
    if (PROMO[setId]) {
      const p = String(c.num).match(/^([A-Z]+)?0*(\d+)$/);
      if (p) promo = new RegExp(`(?:^|[^a-z\\d])${PROMO[setId]}\\s*[-#]?\\s*0*${Number(p[2])}(?![\\d])`, 'i');
    }
    const n = String(c.num).match(/^(?:[A-Z]+)?0*(\d+)/)?.[1];
    return { id: c.tcgdexId, name: c.name, set: c.set, num: c.num, setId, full, promo, n: n ? Number(n) : null,
      setRe: word(fold(c.set.replace(/^EX (?=[A-Z])/, ''))) };
  });
}

// Grade: "PSA 9", "CGC 9.5", "BGS 10". "PSA ready / candidate" is a raw card.
export function gradeOf(title) {
  if (/candidate|worthy|potential|\b(?:psa|cgc|bgs|grad(?:e|ing))\s*ready\b/i.test(title)) return null;
  const m = title.match(/\b(PSA|CGC|BGS|Beckett|SGC|TAG|ACE)\s*[-:]?\s*(10|[1-9](?:\.5)?)(?![\d.])/i);
  if (m) return `${m[1].toUpperCase() === 'BECKETT' ? 'BGS' : m[1].toUpperCase()} ${m[2]}`;
  return /\b(?:PSA|CGC|BGS|Beckett)\b.*\bgraded\b|\bgraded\b.*\b(?:PSA|CGC|BGS)\b/i.test(title) ? 'Gradée' : null;
}

// Version words: ['reverse'], ['1st'], ['holo'], stamps like ['prerelease'], [] when nothing is said.
export function versionHints(title) {
  const t = fold(title);
  const toks = tokensOf(t).filter(x => !['misprint', 'asia', 'reverse'].includes(x));
  const out = [...toks];
  if (/reverse|rev\.? ?holo|\brh\b/i.test(t)) out.push('reverse');
  if (/1st ed|first ed|\b1st\b/i.test(t)) out.push('1st');
  else if (/(?<!reverse |rev\.? ?)\bholo\b/i.test(t) && !/non[- ]?holo/i.test(t) && !out.includes('reverse')) out.push('holo');
  // "Regular", "Non-holo": the normal version, said explicitly.
  if (/\bregular\b|non[- ]?holo/i.test(t) && !out.includes('reverse') && !out.includes('holo')) out.push('normal');
  return [...new Set(out)];
}

// Card condition. From eBay's condition descriptor (card game singles: 400010 Near mint or better, 400015 Lightly
// played (Excellent), 400016 Moderately played (Very good), 400017 Heavily played (Poor)) when the search gives it,
// else from the title. -> { k: 'NM'|'LP'|'MP'|'HP'|'DMG', src: 'a'|'t' } or null (not said).
const COND = ['NM', 'LP', 'MP', 'HP', 'DMG'];
const COND_IDS = { 400010: 'NM', 400015: 'LP', 400016: 'MP', 400017: 'HP', 400011: 'LP', 400012: 'MP', 400013: 'HP' };
const condText = s =>
  /damaged|\bdmg\b/i.test(s) ? 'DMG' : /heavily played|\bpoor\b/i.test(s) ? 'HP' : /moderately played|very good/i.test(s) ? 'MP'
  : /lightly played|excellent/i.test(s) ? 'LP' : /near mint|\bmint\b/i.test(s) ? 'NM' : null;
export function conditionFromApi(descriptors) {
  for (const d of descriptors ?? []) {
    if (String(d.name) !== '40001' && !/card condition/i.test(d.name ?? '')) continue;
    for (const v of d.values ?? []) {
      const raw = v?.content ?? v?.value ?? v;
      const k = COND_IDS[raw] ?? condText(String(raw));
      if (k) return { k, src: 'a' };
    }
  }
  return null;
}
export function conditionFromTitle(title) {
  const t = fold(title).replace(/\b\d+\s*hp\b|\bhp\s*\d+\b/gi, ' '); // "60 HP" = the card's hit points
  const found = new Set();
  if (/\bdamaged\b|\bdmg\b/i.test(t)) found.add('DMG');
  if (/heavily played|\bhp\b/i.test(t)) found.add('HP');
  if (/moderately played|\bmp\b/i.test(t)) found.add('MP');
  if (/lightly played|\blp\b|\bexcellent\b/i.test(t)) found.add('LP');
  if (/near mint|\bnm\b|\bmint\b/i.test(t)) found.add('NM');
  if (!found.size) return null;
  return { k: COND.filter(k => found.has(k)).pop(), src: 't' }; // several said ("NM/LP"): the worst, to be safe
}

// Best card for a title among one Pokémon's indexed cards: { id, q: 'S'|'P' } or null.
export function matchCard(title, pokemonName, index) {
  const t = fold(title);
  if (!word(pokemonName).test(t)) return null;
  const pick = list => [...new Set(list.map(c => c.id))];
  // Sure: full number(s) with set size.
  const fulls = [...new Set([...t.matchAll(FULL)].map(m => numKey(m[1], m[2], m[3])))];
  if (fulls.length > 1) return null; // several cards in one listing
  const byFull = pick(index.filter(c => c.full && fulls.includes(c.full)));
  if (byFull.length === 1) return { id: byFull[0], q: 'S' };
  if (byFull.length > 1) { // same number in two sets ("4/102" Base Set and Base Set Shadowless): the set named in the title, longest name
    const named = index.filter(c => c.full && fulls.includes(c.full) && c.setRe.test(t));
    const longest = Math.max(0, ...named.map(c => c.set.length));
    const best = pick(named.filter(c => c.set.length === longest));
    return best.length === 1 ? { id: best[0], q: 'S' } : null; // else: several cards or ambiguous
  }
  const byPromo = pick(index.filter(c => c.promo?.test(t)));
  if (byPromo.length === 1) return { id: byPromo[0], q: 'S' };
  if (byPromo.length > 1 || fulls.length) return null; // a full number of another card/Pokémon: not ours
  // Probable: number without set size ("#69", "069") and/or exact set name, one card only.
  const nums = new Set([...t.matchAll(/#\s*0*(\d{1,3})(?![\d])|(?:^|\s)(0\d{1,2})(?=\s|$)/g)].map(m => Number(m[1] ?? m[2])));
  const inSet = index.filter(c => c.setRe.test(t));
  // Longest set name wins ("Base Set 2" over "Base Set").
  const longest = Math.max(0, ...inSet.map(c => c.set.length));
  const sets = inSet.filter(c => c.set.length === longest);
  // With the set name, a bare number is enough ("Celestial Storm 25"); grade notes are not numbers of cards.
  const bare = new Set([...t.replace(/\b(?:psa|cgc|bgs|sgc|beckett|tag|ace)\s*[-:]?\s*\d+(?:\.5)?/gi, ' ')
    .matchAll(/(?:^|[\s#])0*(\d{1,3})(?=[\s,.]|$)/g)].map(m => Number(m[1])));
  const both = pick(sets.filter(c => nums.has(c.n) || bare.has(c.n)));
  if (both.length === 1) return { id: both[0], q: 'P' };
  const byNum = pick(index.filter(c => nums.has(c.n)));
  if (!sets.length && byNum.length === 1) return { id: byNum[0], q: 'P' };
  const bySet = pick(sets);
  if (!nums.size && bySet.length === 1) return { id: bySet[0], q: 'P' };
  return null;
}

// Version of a listing among the card's versions, never guessed: { v } when clear, { v: null } = à confirmer.
// Nothing special in the title = the base version (normal, or holo when the card only exists in holo).
// "Regular" / "Non-holo" = normal. Reverse only when "reverse" is said. A stamped or special version only when
// its name is in the title (data/version-aliases.json).
export function versionOf(h, versions) {
  const has = k => versions.find(v => v.key === k);
  const sigOf = v => v.key.startsWith('b:') ? v.key.slice(2) : v.custom ? signature(v.label) : null;
  const stamps = h.filter(x => !['reverse', '1st', 'holo', 'normal'].includes(x));
  if (stamps.length) {
    const sig = [...stamps, ...(h.includes('reverse') ? ['reverse'] : [])].sort().join('+');
    const v = versions.find(x => sigOf(x) === sig) ?? versions.find(x => sigOf(x) && reverseTwin(sigOf(x)) === sig)
      ?? versions.find(x => sigOf(x) === stamps.sort().join('+'));
    return { v: v ?? null };
  }
  if (h.includes('1st')) return { v: has('firstEdition') ?? null };
  if (h.includes('reverse')) return { v: has('reverse') ?? null };
  if (h.includes('holo')) return { v: has('holo') ?? null };
  if (h.includes('normal')) return { v: has('normal') ?? null };
  return { v: has('normal') ?? has('holo') ?? null, base: true };
}

// Comparison of one listing with its reference price.
//  total: CA$ with shipping; tcg: CA$ TCGplayer price of the version (null = none); cond: 'NM'.. or null;
//  coefs: { NM: 1, LP: 0.7, ... }; dealPct: 20; auction / graded / versionKnown: booleans; maxCAD: my max price.
// -> { ref, coef, cond, diff, deal, suspect }. No "Bonne affaire" for auctions, "à confirmer" or graded cards;
// under 20 % of the reference = suspect (probably another version, a proxy or a mistake).
export function assess({ total, tcg, cond, coefs, dealPct, auction, graded, versionKnown, maxCAD }) {
  const c = cond ?? 'LP', coef = coefs[c] ?? 0.7;
  const ref = tcg == null || graded || !versionKnown ? null : tcg * coef;
  const diff = ref ? (total - ref) / ref * 100 : null;
  const cheap = !auction && versionKnown && !graded && ((diff != null && diff <= -dealPct) || (maxCAD != null && total <= maxCAD));
  const suspect = cheap && diff != null && diff <= -80;
  return { ref, coef, cond: c, diff, deal: cheap && !suspect, suspect };
}
