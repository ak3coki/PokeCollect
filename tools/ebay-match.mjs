// eBay listing title -> one card of a Pokémon, without guessing (used by tools/ebay.mjs, no network).
//  "sure"     : Pokémon name + full number with set size ("69/106", "RC5/RC25", "SV001/SV122"),
//               or the full promo code ("SM198", "SWSH071", "XY37", "SVP 046", "MEP 056").
//  "probable" : Pokémon name + number without set size, or + exact set name, when that is one card only.
//  Anything else is ignored. Version words are kept as hints; the app picks the version (it knows Dex versions).
import { tokensOf, setVersionAliases } from '../js/bulba-parse.js';
import { readFileSync } from 'node:fs';

setVersionAliases(JSON.parse(readFileSync(new URL('../data/version-aliases.json', import.meta.url), 'utf8')));

// Titles to drop: lots, fakes, non-English cards, sealed products, accessories, multi-card "pick" listings.
const EXCLUDE = [
  /\blots?\b|\bbundle\b|\bcollection of\b|\bx\s?\d{2,}\b|\b\d{2,}\s?x\b/i,
  /\bproxy\b|\bcustom\b|\borica\b|\bfake\b|\breplica\b|\bunofficial\b|\bfan ?made\b|\bmetal card\b|\b24k\b|\bgold (?:plated|foil card)\b/i,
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
  return [...new Set(out)];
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
  if (byFull.length > 1) return null; // two of this Pokémon's cards named: several cards or ambiguous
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
