// Bulbapedia catalogue: parsing of wiki pages (no network, no browser dependency).
// Used by tools/bulba.mjs and by the in-app refresh button.
//
// Sources, all English prints only:
//  - "<Pokémon> (TCG)" page: every card and its English releases (set + number).
//  - "<Set> (TCG)" pages: special prints with a note (stamps, special holos…) and [Staff]-style markers.
//  - pages linking to a card, with their categories: World Championship Decks, theme decks.

export const BULBA_API = 'https://bulbapedia.bulbagarden.net/w/api.php';

// ---- Small wikitext helpers ----
// Splits template parameters at top level (ignores | inside nested {{ }} and [[ ]]).
function params(body) {
  const out = []; let depth = 0, cur = '';
  for (let i = 0; i < body.length; i++) {
    const two = body.slice(i, i + 2);
    if (two === '{{' || two === '[[') { depth++; cur += two; i++; continue; }
    if (two === '}}' || two === ']]') { depth--; cur += two; i++; continue; }
    if (body[i] === '|' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += body[i];
  }
  out.push(cur);
  return out;
}

// All top-level {{name|…}} templates in a text, as { name, args: [positional], named: {} }.
function templates(text, name) {
  const out = [], open = '{{' + name + '|';
  let i = 0;
  while ((i = text.indexOf(open, i)) >= 0) {
    let depth = 0, j = i;
    for (; j < text.length; j++) {
      if (text.startsWith('{{', j)) { depth++; j++; }
      else if (text.startsWith('}}', j)) { depth--; j++; if (!depth) break; }
    }
    const ps = params(text.slice(i + open.length, j - 1));
    const named = {}, args = [];
    for (const p of ps) {
      const m = p.match(/^\s*([a-z0-9]+)\s*=([\s\S]*)$/i);
      if (m) named[m[1]] = m[2].trim(); else args.push(p.trim());
    }
    out.push({ args, named, raw: text.slice(i, j + 1) });
    i = j + 1;
  }
  return out;
}

// Plain text of a bit of wikitext: {{TCG|X}} -> X, [[A|B]] -> B, markup removed.
export function plain(s) {
  return String(s ?? '')
    .replace(/\{\{TCGMerch\|[^}|]*\|[^}|]*\|([^}|]*)\}\}/g, '$1')
    .replace(/\{\{(?:TCG|TCGMerch)\|([^}|]*)(?:\|([^}]*))?\}\}/g, (m, a, b) => b || a)
    .replace(/\{\{Star\}\}/gi, '☆').replace(/\{\{d\}\}/gi, 'δ').replace(/\{\{ex\}\}/g, ' ex')
    .replace(/\{\{[^}]*\}\}/g, '')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/<[^>]+>/g, ' ').replace(/'''?/g, '').replace(/\s+/g, ' ').trim();
}

// Card page title from {{TCG ID|Set|Name|Num}} or [[Title|text]].
function cardTitle(s) {
  const t = s.match(/\{\{TCG ID\|([^|}]*)\|([^|}]*)\|([^|}]*)/);
  if (t) return { title: `${t[2]} (${t[1]} ${t[3]})`, name: t[2] };
  const l = s.match(/\[\[([^\]|]*\(([^)]*)\))(?:\|([^\]]*))?\]\]/);
  if (l) return { title: l[1], name: l[1].replace(/\s*\([^)]*\)$/, '') };
  return null;
}

// Card images of a card page: [{ file, set }] from the infobox (image/caption, reprintN/recaptionN)
// and the gallery (imageN/captionN). Only captions naming exactly one set are kept, plus the main
// image without a set (it is the card of the page title: certain when the page has a single print).
export function parseCardImages(wikitext) {
  const val = {};
  for (const m of String(wikitext).matchAll(/^\|\s*((?:re)?caption\d*|image\d*|reprint\d+)\s*=\s*(.*)$/gm)) val[m[1]] ??= m[2].trim();
  const out = [];
  for (const [k, file] of Object.entries(val)) {
    const cap = k === 'image' ? val.caption : k.startsWith('reprint') ? val['recaption' + k.slice(7)]
      : k.startsWith('image') ? val['caption' + k.slice(5)] : undefined;
    if (cap === undefined || !/\.(jpe?g|png)$/i.test(file)) continue;
    const sets = [...new Set([...cap.matchAll(/\{\{TCG\|([^|}]+)/g)].map(m => normSet(m[1])))];
    const f = file.replace(/^(File|Image):/i, '');
    if (sets.length === 1) out.push({ file: f, set: sets[0] });
    else if (!sets.length && k === 'image') out.push({ file: f, set: null, main: true }); // page of a single print
  }
  return out;
}

export const normSet = s => plain(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/&/g, ' ').replace(/^ex\s+/, '').replace(/[^a-z0-9]/g, '');
export const normNum = s => String(s ?? '').split('/')[0].toUpperCase().replace(/\d+/g, d => String(Number(d)));

// ---- 1. Pokémon page: cards and English releases ----
// -> [{ title, name, star, prints: [{ set, setLink, num, rarity }] }]
export function parsePokemonPage(wikitext) {
  const cards = [];
  // Each card block = one {{card list/card}} followed by its {{card list/release}} rows.
  const parts = wikitext.split(/(?=\{\{card list\/card\|)/).slice(1);
  for (const part of parts) {
    const [card] = templates(part, 'card list/card');
    const id = cardTitle(card.named.cardname ?? '');
    if (!id) continue;
    const prints = templates(part, 'card list/release')
      .filter(r => r.named.enset && r.named.ennum)
      .map(r => ({ set: plain(r.named.enset), setLink: plain(r.named.ensetlink ?? ''), num: r.named.ennum, rarity: plain(r.named.enrarity ?? '') }));
    if (prints.length) cards.push({ ...id, star: /\{\{Star\}\}|☆/.test(card.named.cardname), prints });
  }
  return cards;
}

// ---- 2. Set page: special prints of one card ----
// Lines {{Setlist/nmentry|num|card|type|||note}} (special print) and {{Setlist/entry|num|…|card<br>card [Staff]|…|notes}}.
// -> [{ num, marker, note }] for prints of `setName` #num whose card name is `name`.
export function parseSetSpecials(wikitext, setName, num, name) {
  const out = [], n = normNum(num), want = normSet(setName);
  const sameCard = c => c && c.name.replace(/\s+/g, ' ').toLowerCase() === name.toLowerCase();
  for (const t of templates(wikitext, 'Setlist/nmentry')) {
    const [no, cardText, , , , note] = t.args;
    const c = cardTitle(cardText ?? '');
    const setOfCard = cardText?.match(/\{\{TCG ID\|([^|}]*)\|/)?.[1];
    if (normNum(no) !== n || !sameCard(c) || !note || (setOfCard && normSet(setOfCard) !== want)) continue;
    out.push({ num, marker: (cardText.match(/\[([^\]]+)\]'''/) ?? [])[1] ?? null, note: plain(note) });
  }
  for (const t of templates(wikitext, 'Setlist/entry')) {
    const [no, , cardText, , , , notes] = t.args;
    if (normNum(no) !== n || !cardText) continue;
    const segs = cardText.split(/<br\s*\/?>/i), noteSegs = String(notes ?? '').split(/<br\s*\/?>/i);
    segs.forEach((seg, i) => {
      const marker = seg.match(/\[([^\]]+)\]/)?.[1];
      if (marker && sameCard(cardTitle(seg))) out.push({ num, marker: plain(marker), note: plain(noteSegs[i] ?? '') });
    });
  }
  return out;
}

// ---- 3. Pages linking to a card: decks ----
// pages: [{ title, categories: [string] }] -> [{ kind: 'wcd'|'theme'|'other', deck }]
export function deckLinks(pages) {
  const out = [];
  for (const p of pages) {
    const cats = p.categories ?? [];
    const deck = p.title.replace(/\s*\(TCG\)$/, '');
    if (/^List of|Online/i.test(p.title)) continue; // lists, digital game decks
    if (cats.some(c => /World Championship Decks/i.test(c))) out.push({ kind: 'wcd', deck, title: p.title });
    // Theme decks: reprints identical to the set card (excluded by default). Trainer Kits are listed as own prints.
    else if (cats.some(c => /Theme Decks|Battle Academy/i.test(c))) out.push({ kind: 'theme', deck });
  }
  return out;
}

// ---- Versions: canonical signature, display name, family, tier ----
// Known words of version names. Anything else is ignored; a note with none of them is "to check".
const TOKENS = [
  ['staff', /\bstaff\b/i],
  ['prerelease', /pre-?release/i],
  ['league', /\bleague\b/i],
  ['play', /play! ?pok[eé]mon|pok[eé]mon play\b|prize pack/i], // Prize Pack Series cards carry the Play! Pokémon stamp
  ['worlds', /world championships?\b(?! deck)|\bworlds\b/i],
  ['nationals', /national championships?|\bnationals\b/i],
  ['regionals', /regional championships?|\bregionals\b/i],
  ['states', /state(?:s|\/province)? championships?/i],
  ['city', /city championships?/i],
  ['championships', /championships?\b(?! deck)/i],
  ['wizardworld', /wizard world/i], ['gencon', /gen ?con/i],
  ['pokemonday', /pok[eé]mon day/i],
  ['distributor', /distributor meeting/i],
  ['ebgames', /eb ?games/i], ['gamestop', /gamestop/i], ['toysrus', /toys .?r.? us/i],
  ['buildabear', /build-a-bear/i], ['burgerking', /burger king/i], ['pokemoncenter', /pok[eé]mon center/i],
  ['calendar', /calendar/i], ['trickortrade', /trick or trade/i], ['gym', /tcg gym/i],
  ['expansionstamp', /expansion stamp|set stamp/i],
  ['noereader', /e-reader/i],
  ['jumbo', /\bjumbo\b/i],
  ['cosmos', /cosmos/i], ['sheen', /sheen/i], ['crosshatch', /crosshatch/i], ['tinsel', /tinsel/i],
  ['sequin', /sequin/i], ['crackedice', /cracked ice/i], ['confetti', /confetti/i], ['mirror', /mirror holo/i],
  ['waterweb', /water web/i], ['mirage', /mirage holo/i],
  ['pokeball', /pok[eé] ?ball/i], ['masterball', /master ?ball/i], ['friendball', /friend ?ball/i], ['loveball', /love ?ball/i],
  ['greatball', /great ?ball/i], ['ultraball', /ultra ?ball/i], ['quickball', /quick ?ball/i], ['duskball', /dusk ?ball/i],
  ['energypattern', /energy symbol/i], ['shadowless', /shadowless/i],
  ['celebration30', /30th (?:celebration|anniversary)/i],
  ['reverse', /\breverse\b/i], // "Reverse Holo", "Reverse Cosmos Holo"…
  ['asia', /\basia\b|asian|indonesia|malaysia|singapore|philippines|thailand|taiwan|korea/i],
  ['misprint', /misprint|error/i],
];
const HOLO = new Set(['cosmos', 'sheen', 'crosshatch', 'tinsel', 'sequin', 'crackedice', 'confetti', 'mirror', 'waterweb', 'mirage',
  'pokeball', 'masterball', 'friendball', 'loveball', 'greatball', 'ultraball', 'quickball', 'duskball', 'energypattern']);
const LABEL = {
  staff: 'Staff', prerelease: 'Prerelease', league: 'Pokémon League', play: 'Play! Pokémon', worlds: 'World Championships',
  nationals: 'National Championships', regionals: 'Regional Championships', states: 'State Championships',
  city: 'City Championships', championships: 'Championships', wizardworld: 'Wizard World', gencon: 'GenCon', pokemonday: 'Pokémon Day',
  distributor: 'Distributor Meeting', ebgames: 'EB Games', gamestop: 'GameStop', toysrus: 'Toys "R" Us',
  buildabear: 'Build-A-Bear Workshop', burgerking: 'Burger King', pokemoncenter: 'Pokémon Center', calendar: 'Calendar',
  trickortrade: 'Trick or Trade', gym: 'Pokémon TCG Gym', expansionstamp: 'Expansion Stamp', noereader: 'No e-Reader Logo', jumbo: 'Jumbo',
  cosmos: 'Cosmos Holo', sheen: 'Sheen Holo', crosshatch: 'Crosshatch Holo', tinsel: 'Tinsel Holo', sequin: 'Sequin Holo',
  crackedice: 'Cracked Ice Holo', confetti: 'Confetti Holo', mirror: 'Mirror Holo', waterweb: 'Water Web Holo', mirage: 'Mirage Holo',
  pokeball: 'Poké Ball Pattern', masterball: 'Master Ball Pattern', friendball: 'Friend Ball Pattern', loveball: 'Love Ball Pattern',
  greatball: 'Great Ball Pattern', ultraball: 'Ultra Ball Pattern', quickball: 'Quick Ball Pattern', duskball: 'Dusk Ball Pattern',
  energypattern: 'Energy Symbol Pattern', shadowless: 'Shadowless', reverse: 'Reverse Holo', celebration30: '30th Celebration',
  asia: 'Asia', misprint: 'Misprint',
};

// ---- Version name dictionary (data/version-aliases.json), loaded once by the app and the tools ----
let SYNONYMS = [], EXTRA = [], PROMO_BASE = [];
export function setVersionAliases(d) {
  SYNONYMS = (d?.synonyms ?? []).map(x => [new RegExp(x.match, 'gi'), ` ${x.as} `]);
  EXTRA = (d?.stamps ?? []).map(x => ({ ...x, re: new RegExp(x.match, 'i') }));
  for (const x of EXTRA) { LABEL[x.id] = x.label; if (x.holo) HOLO.add(x.id); if (x.rare) RARE.add(x.id); }
  PROMO_BASE = (d?.promoBase ?? []).map(m => new RegExp(m, 'i'));
}
const withSynonyms = text => SYNONYMS.reduce((t, [re, as]) => t.replace(re, as), String(text ?? ''));
// "Where the promo came from" words (In-Store Event, Collection Box…): on a Black Star Promo card it is the promo itself.
export const isPromoOrigin = text => !tokensOf(text).length && PROMO_BASE.some(re => re.test(text));
export const isPromoSet = setId => /^(?:np|basep|dpp|hgssp|bwp|xyp|smp|swshp|svp|mep)$/.test(setId ?? '');
// '"Mega Evolution" Stamp', 'Mega Evolution Stamped' on a card of the Mega Evolution set = Expansion Stamp.
export function ownSetStamp(text, setName) {
  const m = plain(text).replace(/["“”]/g, '').match(/^(.*?)\s+stamp(?:ed)?\b/i);
  return !!(m && setName && normSet(m[1]) === normSet(setName));
}

export function tokensOf(text) {
  text = withSynonyms(text);
  let toks = [...TOKENS.filter(([, re]) => re.test(text)).map(([t]) => t), ...EXTRA.filter(x => x.re.test(text)).map(x => x.id)];
  if (toks.some(t => ['worlds', 'nationals', 'regionals', 'states', 'city'].includes(t))) toks = toks.filter(t => t !== 'championships');
  return toks;
}

// Same signature = same version. Holo pattern is ignored when there is a stamp/event
// ("Staff Crosshatch Holo City Championships promo" = Dex "City Championships (Staff)").
// "Reverse" always counts (Dex has both "Normal (No e-Reader Logo)" and "Reverse Holo (No e-Reader Logo)").
export function signature(text) {
  // Battle Academy: each numbered deck stamp is its own version.
  // Same deck stamp named '"1" Charizard Deck stamp' (Bulbapedia) or '#1 Charizard Stamped' (TCGplayer) -> ba:1charizard
  if (/battle academy/i.test(text) && !/^Deck : /.test(text)) {
    const m = plain(text).match(/["#]\s*(\d+)"?\s+([a-z]+)/i);
    return 'ba:' + (m ? m[1] + m[2].toLowerCase() : plain(text).toLowerCase().replace(/[^a-z0-9]/g, ''));
  }
  const deck = String(text).match(/^Deck : (.+)$/);
  if (deck) return 'deck:' + deck[1].toLowerCase(); // deck reprint (same as Bulbapedia's theme decks)
  if (/world championships? deck/i.test(text)) return 'wcd:' + plain(text).toLowerCase().replace(/^.*?deck(?: \d{4})?:?\s*/, '').replace(/\s+by\s+.*$/, '').replace(/[^a-z0-9]/g, '');
  const toks = tokensOf(text);
  const events = toks.filter(t => !HOLO.has(t) && t !== 'reverse');
  const sig = (events.length ? [...events, ...toks.filter(t => t === 'reverse')] : toks).sort();
  return sig.length ? sig.join('+') : null;
}

// Signature that keeps the holo pattern, used only to tell apart two versions with the same signature
// (TCGplayer "Play! Pokémon" Normal and "Play! Pokémon (Cosmos Holo)" -> 'play' and 'cosmos+play').
export function holoSig(text) {
  const toks = tokensOf(text);
  return toks.length ? [...new Set(toks)].sort().join('+') : null;
}

// Bulbapedia version read again from its note with today's words (data/bulba is rebuilt rarely).
export function refreshVersion(v) {
  if (!v?.note || /^(?:deck|wcd|ba):/.test(v.sig ?? '')) return v;
  const sig = signature(v.note);
  return sig ? { ...v, sig, name: displayName(v.note) || v.name } : v;
}

// Same stamp named with or without "Reverse Holo": Dex says "Play! Pokémon", Bulbapedia "Reverse Holo Pokémon Play stamp".
// Only for stamps (not holo patterns: Cosmos Holo and Reverse Cosmos are different prints). 'play' -> 'play+reverse'
export function reverseTwin(sig) {
  if (!sig || sig.includes(':')) return null;
  const t = sig.split('+');
  return t.includes('reverse') || !t.some(x => !HOLO.has(x)) ? null : [...t, 'reverse'].sort().join('+');
}

// Battle Academy deck stamp: { year, num, deck }. '"1" Armarouge Deck stamp Battle Academy 2024 exclusive',
// 'Battle Academy 2022 #1 Charizard Stamped' -> num 1; Dex 'Battle Academy 2024: Armarouge Deck' -> no num.
export function battleAcademy(text) {
  const t = plain(text), year = t.match(/battle academy\s*(\d{4})/i)?.[1] ?? '';
  const m = t.match(/["#]\s*(\d+)"?\s+([a-z]+)/i);
  const deck = m?.[2] ?? t.replace(/battle academy\s*(\d{4})?\s*:?/i, ' ').match(/([A-Z][a-z]+)\s+deck/)?.[1]
    ?? t.replace(/battle academy\s*(\d{4})?\s*:?/i, ' ').trim().split(/\s+/)[0] ?? '';
  return { year, num: m?.[1] ?? null, deck: deck.charAt(0).toUpperCase() + deck.slice(1).toLowerCase() };
}

export function displayName(text) {
  const sig = signature(text) ?? '';
  if (sig.startsWith('ba:')) {
    const b = battleAcademy(text);
    return `Battle Academy${b.year ? ' ' + b.year : ''} · ${b.deck}${b.num ? ' #' + b.num : ''}`;
  }
  if (/^(wcd|deck):/.test(sig)) return plain(text);
  const toks = tokensOf(text);
  const events = toks.filter(t => !HOLO.has(t) && t !== 'staff');
  const holo = toks.filter(t => HOLO.has(t) || t === 'reverse');
  const pattern = holo.filter(t => t !== 'reverse');
  // "Cosmos Reverse Holo" -> « Reverse Cosmos Holo » (not just « Reverse Holo »)
  const main = events.length === 1 && events[0] === 'reverse' && pattern.length ? 'Reverse ' + pattern.map(t => LABEL[t]).join(' · ')
    : (events.length ? events : holo).map(t => LABEL[t]).join(' · ');
  return toks.includes('staff') ? `${main || 'Promo'} (Staff)` : main;
}

var RARE = new Set(['staff', 'distributor', 'wizardworld', 'gencon', 'pokemonday', 'worlds', 'nationals', 'regionals', 'states',
  'city', 'championships', 'toysrus', 'buildabear', 'burgerking']);
export const tierOf = (text, { star = false } = {}) => star || tokensOf(text).some(t => RARE.has(t)) ? 'rare' : 'core';

// Default exclusions (editable in Settings).
export const EXCLUSIONS = [
  { id: 'jumbo', label: 'Jumbo', test: t => tokensOf(t).includes('jumbo') },
  { id: 'asia', label: 'Cartes non anglaises (Asia Promo…)', test: t => tokensOf(t).includes('asia') },
  { id: 'misprint', label: 'Erreurs d’impression', test: t => tokensOf(t).includes('misprint') },
  { id: 'theme', label: 'Cartes de decks normaux identiques à la carte du set', test: t => /^Deck : /.test(t) },
];
