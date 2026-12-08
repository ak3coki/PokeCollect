// Strict version reading (December 2026), shared by the app, the Worker and the tools (plain JS, no browser/Node API).
// Rule: a premium version only when it is written; else the most common, cheapest one. Hedged ("like 1st edition",
// "1st edition?", "possibly shadowless", "1st or unlimited") or contradictory ("shadowless 1st edition unlimited")
// words = "version à confirmer": no « Bonne affaire », alert at most « à vérifier » on the cheapest version.
// readVersion(title) -> hints array (same format as before, so stored hints keep working):
//   tokens of js/bulba-parse.js (stamps, holo patterns…) + '1st', 'shadowless', 'reverse', 'holo', 'normal',
//   'unlimited', 'wcd', 'print9900', and '?<reason>' when in doubt.
// pickVersion(h, versions) -> { v } | { v: null, doubt, cands } (cands: keys of the plausible versions).
import { tokensOf, signature, reverseTwin } from './bulba-parse.js';

const fold = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’`]/g, "'").toLowerCase();

// Spellings -> one marker each (markers use "_" so the usual keyword lists don't see them).
const SPELL = [
  // World Championships decks (gold border, "not for tournament play" back): before the stamp words.
  [/\bworld championships?\s*decks?\b|\bwcd\b|\bgold[\s-]border(?:ed)?\b|\bnot (?:for|tournament) (?:tournament )?(?:play|use|legal)\b/g, ' _wcd_ '],
  // No e-Reader logo (an error print) vs the e-Reader era cards that simply have the strip.
  [/\b(?:no|without|missing|w\/o)\s+e[\s-]?reader(?:\s+logo)?\b/g, ' _noereader_ '],
  [/\be[\s-]?reader\b/g, ' _ereader_ '],
  // Shadowless: "shadowless", "shadow less", "shadow-less", "no shadow".
  [/\bshadow[\s-]*less\b|\bno[\s-]shadow\b/g, ' _shadowless_ '],
  // 1st Edition: "1st edition", "1st ed", "1st ed.", "1st. edition", "1 st edition", "1ed", "1st edt", "first edition",
  // "1stedition", "1st-edition"; a bare "1st" too, except "1st place/gen/partner/print/movie/anniversary/day/run".
  [/\b(?:1\s?st|first|1)[\s.-]*(?:ed(?:ition|it|t)?\b\.?|edition)|\b1ed\b|\b1st(?=[\s\/?.!]|$)(?!\s+(?:place|gen|generation|partner|print|movie|anniversary|day|run|class)\b)/g, ' _1st_ '],
  [/\bunlimited\b|\bunl\b|\bunltd\b/g, ' _unlimited_ '],
  // 1999-2000 print (Base Set "4th print", UK print).
  [/\b1999\s*[-\/]\s*2000\b|\b99\s*[-\/]\s*00\b|\b4th print\b|\buk print\b/g, ' _print9900_ '],
  [/\bnon[\s-]?holo(?:foil|graphic)?\b|\bnot\s+(?:a\s+)?holo\b|\bno\s+holo\b/g, ' _nonholo_ '],
  [/\brev(?:erse)?\.?[\s-]*holo(?:foil|graphic)?\b|\brh\b|\breverse\b/g, ' _reverse_ '],
  [/\b(?:no|non|without|un)[\s-]?stamp(?:ed)?\b/g, ' _nostamp_ '],
  // Wizards Black Star Promo "W" stamp.
  [/\bw[\s-]?stamp(?:ed)?\b|\bw[\s-]promo\b/g, ' _wstamp_ '],
];
const PREMIUM = ['_1st_', '_shadowless_', '_reverse_', '_print9900_', '_wcd_', '_noereader_', '_wstamp_'];
// Hedges before a premium word, or "?" right after it.
const HEDGE = /\b(?:like|looks? like|similar to|style|possibl[ey]|maybe|perhaps|might be|may be|could be|unsure|not sure|unknown|unverified|potential(?:ly)?|probabl[ey]|if)\s+(?:an?\s+|the\s+)?$/;
const NEG = /\b(?:not|no|non|isn'?t|is not|without|w\/o|never)\s+(?:an?\s+|the\s+)?$/;

export function readVersion(title) {
  let t = ' ' + fold(title).replace(/[()[\]{},;|]/g, ' ') + ' ';
  for (const [re, to] of SPELL) t = t.replace(re, to);
  const out = new Set(), doubt = [];
  // Premium words: negated ("not 1st edition") = not said; hedged ("like 1st edition", "1st edition?") = doubt;
  // "1st or unlimited", "1st/unlimited", "holo vs reverse" = doubt.
  for (const w of [...PREMIUM, '_unlimited_', '_nonholo_', '_nostamp_']) {
    let i = t.indexOf(w);
    while (i >= 0) {
      const before = t.slice(Math.max(0, i - 30), i), after = t.slice(i + w.length, i + w.length + 12);
      if (NEG.test(before) && PREMIUM.includes(w)) t = t.slice(0, i) + ' '.repeat(w.length) + t.slice(i + w.length);
      else {
        if (HEDGE.test(before) || /^\s*\?/.test(after)) doubt.push('mot hésitant');
        if (/^\s*(?:or|\/|vs\.?|versus)\s*_/.test(after) || /_\s*(?:or|\/|vs\.?|versus)\s*$/.test(before)) doubt.push('deux versions possibles');
        out.add(w.slice(1, -1));
      }
      i = t.indexOf(w, i + 1);
    }
  }
  // Stamps, holo patterns, events (js/bulba-parse.js keywords) on the text without our markers.
  // Negated stamp words ("not staff", "no prerelease stamp") are not said.
  const plain = t.replace(/_[a-z0-9]+_/g, ' ').replace(/\b(?:not|no|non|without|never)\s+(?:an?\s+)?(?:staff|pre-?release|league|promo)\b/g, ' ');
  for (const k of tokensOf(plain)) if (!['misprint', 'asia', 'reverse', 'noereader', 'shadowless'].includes(k)) out.add(k);
  if (/\bholo(?:foil|graphic)?\b/.test(plain) && !out.has('reverse')) out.add('holo');
  if (/\bregular\b/.test(plain) && !out.has('reverse') && !out.has('holo')) out.add('nonholo');
  // Hedged anywhere ("like staff stamp", "staff?") with a stamp or premium word: doubt. "Like new" is a condition.
  const premium = [...out].some(k => STAMPISH(k) || ['1st', 'shadowless', 'reverse', 'wcd', 'noereader', 'print9900'].includes(k));
  if (premium && (/\b(?:like|looks like|similar to|possibl[ey]|maybe|perhaps|might be|may be|could be|unsure|not sure|unverified|potentially|probabl[ey])\b(?!\s+new\b)/.test(plain) || /\?/.test(t))) doubt.push('mot hésitant');
  // Contradictions.
  if (out.has('1st') && out.has('unlimited')) doubt.push('1st Edition et Unlimited');
  if (out.has('nonholo') && (out.has('holo') || out.has('reverse'))) doubt.push('holo et non holo');
  if (out.has('nostamp') && [...out].some(k => STAMPISH(k))) doubt.push('tampon et sans tampon');
  if (out.has('shadowless') && out.has('print9900')) doubt.push('Shadowless et 1999-2000');
  const h = [...out].filter(k => k !== 'nostamp').map(k => k === 'nonholo' ? 'normal' : k === 'ereader' ? null : k).filter(Boolean);
  if (doubt.length) h.push('?' + [...new Set(doubt)].join(', '));
  return h;
}
const SPECIAL = new Set(['1st', 'shadowless', 'reverse', 'holo', 'normal', 'unlimited', 'wcd', 'print9900', 'noereader', 'ereader', 'nostamp', 'nonholo']);
const STAMPISH = k => !SPECIAL.has(k) && !k.startsWith('?');

// Signature of a version name, "1st Edition" included ("1st Edition (Shadowless)" -> first+shadowless, which the
// usual keyword list would read as plain "Shadowless").
export function versionSig(label) {
  const s = signature(label);
  if (!/\b1st\b|first ed/i.test(label ?? '')) return s;
  return ['first', ...(s ? s.split('+') : [])].sort().join('+');
}

// Version among the card's versions [{ key, label, custom }]: never a premium one that is not written.
export function pickVersion(h, versions) {
  const has = k => versions.find(v => v.key === k);
  const sigOf = v => v.key.startsWith('b:') ? v.key.slice(2) : v.custom ? versionSig(v.label) : null;
  const bySig = s => versions.find(v => sigOf(v) === s);
  const base = () => has('normal') ?? has('holo') ?? null;
  const cands = () => [...new Set([base()?.key, ...versions.filter(v => h.some(x => (sigOf(v) ?? v.key).split('+').includes(x === '1st' ? 'first' : x))).map(v => v.key)].filter(Boolean))];
  const no = doubt => ({ v: null, doubt, cands: cands() });
  const q = h.find(x => x.startsWith('?'));
  if (q) return no(q.slice(1));
  const stamps = h.filter(STAMPISH);
  if (h.includes('wcd')) { const w = versions.filter(v => /^b:wcd:/.test(v.key) || /world championships? deck/i.test(v.label)); return w.length === 1 && !stamps.length ? { v: w[0] } : no('deck World Championships'); }
  if (h.includes('1st')) {
    if (stamps.length) return no('1st Edition et tampon');
    // Base Set (it has a Shadowless version): 1st Edition = 1st Edition Shadowless; other WOTC sets: 1st Edition, and
    // "Shadowless" written there is a doubt.
    if (h.includes('shadowless') && !bySig('shadowless') && !bySig('first+shadowless')) return no('Shadowless inconnue pour cette carte');
    const v = bySig('first+shadowless') ?? has('firstEdition');
    return v ? { v } : no('1st Edition inconnue pour cette carte');
  }
  if (h.includes('shadowless')) { const v = bySig('shadowless'); return v && !stamps.length ? { v } : no('Shadowless inconnue pour cette carte'); }
  if (h.includes('print9900')) { const v = bySig('print9900'); return v ? { v } : { v: base(), base: true }; }
  if (h.includes('noereader')) {
    const sig = h.includes('reverse') ? 'noereader+reverse' : 'noereader';
    const v = bySig(sig); return v ? { v } : no('No e-Reader Logo inconnue pour cette carte');
  }
  if (stamps.length) {
    const sig = [...stamps, ...(h.includes('reverse') ? ['reverse'] : [])].sort().join('+');
    const v = bySig(sig) ?? versions.find(x => sigOf(x) && reverseTwin(sigOf(x)) === sig) ?? bySig([...stamps].sort().join('+'));
    return v ? { v } : no('version écrite inconnue pour cette carte');
  }
  if (h.includes('reverse')) { const v = has('reverse'); return v ? { v } : no('Reverse inconnue pour cette carte'); }
  if (h.includes('holo')) { const v = has('holo'); return v ? { v } : no('Holo inconnue pour cette carte'); }
  if (h.includes('normal')) { const v = has('normal'); return v ? { v } : no('non holo inconnue pour cette carte'); }
  return { v: base(), base: true };
}

// Japanese (and other non-English) listings the old list missed: Japanese set codes and promo numbers.
export const nonEnglish = title => /\b(?:sv|s|sm)\d{1,2}[a-z]\b|\/\s*(?:s|sv|sm|xy|bw)-?p\b|\bcp\d\b|\bvmax climax\b|\bvstar universe\b|\bshiny treasure\b|\bterastal festival\b|\bpokemon card game\b/i.test(fold(title));

// TCGplayer version with a "1st Edition" price and another one ("Unlimited"): two versions. Base Set "Shadowless" =
// the Unlimited price of the TCGplayer "Shadowless" product (not Base Set's), "1st Edition Shadowless" = its 1st Edition
// price. Used where data/tcgcsv versions are read (tools/tcgcsv.mjs writes them split too).
export function splitFirst(list) {
  const out = [];
  for (const t of list ?? []) {
    const subs = Object.keys(t.subs ?? {}), fi = subs.find(s => /1st/i.test(s)), un = subs.find(s => !/1st/i.test(s));
    if (!fi || !un || t.sig?.startsWith('first+') || t.sig === 'wcd?') { out.push(t); continue; }
    const { subs: _, ...rest } = t;
    out.push({ ...rest, price: t.subs[un], sub: un }, { ...rest, sig: 'first+' + t.sig, name: '1st Edition ' + t.name, price: t.subs[fi], sub: fi });
  }
  return out;
}
