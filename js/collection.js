// Cards of a Pokémon with their versions (variants), progress and master set counting.
import { getPokemonCards, getTcgdexVariants, getPtcgVariants, ptcgKey, toCard, getCard, variantPrice, tcgplayerPrice, VARIANTS } from './api.js';
import { getState, getCardState, isOwned, isHidden, isVariantHidden, ensureCustom, toggleVariant } from './store.js';
import { loadBulba } from './bulba.js';
import { signature, reverseTwin, battleAcademy, tierOf, setVersionAliases, holoSig, refreshVersion, displayName } from './bulba-parse.js';
import { crossConfirm, buildToCheck, setSetNames } from './resolve.js';
import { splitFirst, versionSig } from './version-rules.js';

// Version name dictionary (data/version-aliases.json), needed before any version is read.
const aliasData = await fetch(new URL('../data/version-aliases.json', import.meta.url)).then(r => r.json()).catch(() => null);
setVersionAliases(aliasData);
setSetNames(aliasData?.setNames);

const ORDER = ['normal', 'holo', 'reverse', 'firstEdition', 'wPromo'];

// TCGplayer version read again from its product name with today's words, only when that adds words
// ("(30th Celebration) (Reverse Holo)": 'reverse' -> 'celebration30+reverse'; data/tcgcsv is rebuilt once a day).
// Two products left with one signature are told apart by the holo pattern ("Play! Pokémon" / "(Cosmos Holo)").
function refreshTcg(list) {
  const extra = v => v.mass?.match(/\(.*\)/)?.[0] ?? '';
  const out = list.map(v => {
    if (!extra(v) || /:|\?|shadowless|first/.test(v.sig)) return v;
    const s = signature(extra(v)), old = v.sig.split('+');
    return s && s !== v.sig && old.every(t => s.split('+').includes(t)) ? { ...v, sig: s, name: displayName(extra(v)) || v.name } : v;
  });
  for (const v of out) {
    if (/:|\?/.test(v.sig) || !out.some(o => o !== v && o.sig === v.sig)) continue;
    const full = holoSig(extra(v));
    if (full) v.sig = [...new Set([...v.sig.split('+'), ...full.split('+')])].sort().join('+');
  }
  return out;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// TCGplayer catalogue from tcgcsv.com, built daily by tools/tcgcsv.mjs (the app never calls tcgcsv).
const tcgMemory = new Map();
export function loadTcg(dexId) {
  if (!tcgMemory.has(dexId)) tcgMemory.set(dexId, fetch(new URL(`../data/tcgcsv/${dexId}.json`, import.meta.url))
    .then(r => r.ok ? r.json() : null).catch(() => null));
  return tcgMemory.get(dexId);
}

// Which versions exist: TCGplayer finishes from tcgcsv when it knows the card, else pokemontcg.io
// (what TCGplayer sells), else TCGdex flags, else "normal". Also keeps pokemontcg.io prices (USD).
function attachBaseVersions(cards, tdv, ptcg) {
  for (const c of cards) {
    const pk = ptcg && ptcgKey(c);
    const prices = pk && ptcg[pk];
    const tcg = Object.keys(c.tcg?.base ?? {});
    c.baseVersions = tcg.length ? tcg : prices ? Object.keys(prices) : (tdv[c.id]?.length ? tdv[c.id] : ['normal']);
    c.prices = { ...(prices || {}) };
    for (const k in c.prices) if (c.prices[k] == null) delete c.prices[k];
  }
  return cards;
}

// Standard versions with no pokemontcg.io price: TCGplayer price from the TCGdex card detail
// (cached one day). Returns true if a price was added.
async function addTcgdexPrices(cards) {
  const queue = cards.filter(c => c.baseVersions.some(k => c.prices[k] == null && c.tcg?.base?.[k] == null));
  let added = false;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let c; (c = queue.shift());) {
      const d = await getCard(c.id).catch(() => null);
      if (!d) continue;
      for (const k of Object.keys(VARIANTS)) {
        const p = variantPrice(d, k) ?? (c.baseVersions.length === 1 && c.baseVersions[0] === k ? tcgplayerPrice(d) : null);
        if (p != null && c.prices[k] == null) { c.prices[k] = p; added = true; }
      }
    }
  }));
  return added;
}

// Bulbapedia catalogue: special versions on known cards, and cards the Pokémon list missed.
const SUB = { 'Normal': 'normal', 'Holofoil': 'holo', 'Reverse Holofoil': 'reverse', 'Unlimited Holofoil': 'holo',
  'Unlimited': 'normal', '1st Edition Holofoil': 'firstEdition', '1st Edition Normal': 'firstEdition', '1st Edition': 'firstEdition' };
const resolved = new Map(); // dexId -> cards created by cross-confirmation (with the items they settle)

async function attachBulba(dexId, cards) {
  const [cat, tcg] = await Promise.all([loadBulba(dexId).catch(() => null), loadTcg(dexId)]);
  for (const c of cards) attachTcg(c, tcg);
  // Cards missing from the APIs, confirmed by 2+ sources (kept in the collection once created).
  resolved.set(dexId, crossConfirm(dexId, cat, tcg));
  for (const e of Object.values(getState().extraCards ?? {})) {
    if (e.dexId !== dexId || cards.some(c => c.id === e.id)) continue;
    const base = {};
    for (const [sub, p] of Object.entries(e.tcgBase ?? {})) if (SUB[sub]) base[SUB[sub]] ??= p;
    const versions = e.tcgVersions ?? [];
    cards.push({ ...e, tcg: Object.keys(base).length || versions.length ? { base, versions, updated: tcg?.updated } : null });
  }
  if (!cat) return cards;
  const byId = new Map(cards.map(c => [c.id, c]));
  for (const e of cat.cards) {
    if (!e.tcgdexId) continue;
    let c = byId.get(e.tcgdexId);
    if (!c && e.card) {
      c = await toCard(e.card, e.card.setId).catch(() => null);
      if (!c) continue;
      c.fromBulba = true; attachTcg(c, tcg); byId.set(c.id, c); cards.push(c);
    }
    if (!c) continue;
    c.bulba = e.versions.map(refreshVersion); c.star = e.star;
    if (!c.image && e.image) c.bulbaImage = e.image;
  }
  const num = s => parseInt(s, 10) || 0;
  return cards.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999')
    || a.setId.localeCompare(b.setId) || num(a.localId) - num(b.localId));
}

function attachTcg(c, tcg) {
  const e = tcg?.cards?.[c.id];
  if (e) c.tcg = { ...e, updated: tcg.updated };
}

// Cards of a Pokémon, each with `baseVersions`. Renders right away with TCGdex data;
// if pokemontcg.io answers later, `onUpgrade(cards)` is called with refined versions.
export async function getEntries(dexId, onUpgrade) {
  const [base, tdv] = await Promise.all([
    getPokemonCards(dexId),
    getTcgdexVariants(dexId).catch(() => ({})),
  ]);
  const cards = await attachBulba(dexId, base);
  const ptcgPromise = getPtcgVariants(dexId).catch(() => null);
  const ptcg = await Promise.race([ptcgPromise, sleep(400).then(() => undefined)]);
  const copy = list => list.map(c => ({ ...c, prices: { ...c.prices } }));
  // Later: pokemontcg.io versions/prices if it was slow, then TCGdex prices for what is still missing.
  const later = async () => {
    let list = cards;
    if (ptcg === undefined) {
      const p = await ptcgPromise;
      list = attachBaseVersions(copy(cards), tdv, p);
      if (p) onUpgrade?.(list);
    }
    const more = copy(list);
    if (await addTcgdexPrices(more)) onUpgrade?.(more);
  };
  attachBaseVersions(cards, tdv, ptcg);
  later().catch(() => {});
  return cards;
}

// Versions of a card right now: base ones + owned/known standard ones + custom ones (Dex, by hand)
// + Bulbapedia ones not already there. [{ key, label, custom, bulba?, fromBulba? }]
export function versionsOf(card) {
  const st = getCardState(card.id);
  const keys = new Set(card.baseVersions);
  for (const k of [...Object.keys(st?.variants ?? {}), ...(st?.known ?? [])]) if (VARIANTS[k]) keys.add(k);
  const out = ORDER.filter(k => keys.has(k)).map(key => ({ key, label: VARIANTS[key], custom: false }));
  // Read again here too: the device copy of the cards (allcards.js, up to 12 h) keeps the old reading.
  const bulba = new Map((card.bulba ?? []).map(refreshVersion).map(v => [v.sig, v]));
  const tcg = new Map(), wcd = [];
  // A TCGplayer version with 1st Edition and Unlimited prices is two versions (Base Set Shadowless / 1st Edition Shadowless).
  for (const t of splitFirst(refreshTcg(card.tcg?.versions ?? []))) t.sig === 'wcd?' ? wcd.push(t) : tcg.set(t.sig, t);
  // "Play! Pokémon (Cosmos Holo)" takes the Cosmos one when TCGplayer/Bulbapedia sell both (see holoSig).
  const customs = (st?.custom ?? []).map(c => {
    if (c.key.startsWith('b:')) return { c, sig: c.key.slice(2) };
    const sig = versionSig(c.name), full = holoSig(c.name);
    return { c, sig: full && full !== sig && (tcg.has(full) || bulba.has(full)) ? full : sig };
  });
  const sigs = new Set(customs.map(x => x.sig));
  // Exact signature first, else its "Reverse Holo" twin when no one else claims it (see reverseTwin).
  const take = (map, sig, twinOk) => {
    let k = sig && map.has(sig) ? sig : null;
    const twin = !k && twinOk && reverseTwin(sig);
    if (twin && map.has(twin) && !sigs.has(twin)) k = twin;
    const hit = k ? map.get(k) : null;
    if (k) map.delete(k);
    return hit;
  };
  // Battle Academy: Dex says only the deck ("Battle Academy 2024: Armarouge Deck"), Bulbapedia/TCGplayer give each
  // numbered stamp ("1", "14", "17"). The vague one is left out when the precise ones are known and it isn't owned.
  const preciseBA = [...bulba.keys(), ...tcg.keys()].filter(s => /^ba:\d/.test(s));
  const vagueBA = c => {
    if (!c.sig?.startsWith('ba:') || /^ba:\d/.test(c.sig) || st?.variants?.[c.c.key]) return false;
    const deck = battleAcademy(c.c.name).deck.toLowerCase();
    return deck && preciseBA.some(s => s.replace(/^ba:\d+/, '') === deck);
  };
  for (const { c, sig } of customs.filter(x => !vagueBA(x))) {
    const twinOk = !/holo/i.test(c.name); // "Play! Pokémon (Cosmos Holo)" is not the reverse one
    const b = take(bulba, sig, twinOk), t = take(tcg, sig, twinOk);
    // A saved catalogue version shows today's catalogue name.
    const label = c.key.startsWith('b:') ? b?.name ?? t?.name ?? c.name : c.name;
    // Saved catalogue copy of the card's own Reverse/Normal/Holo, found nowhere any more: same as the base one.
    if (c.key.startsWith('b:') && !b && !t && keys.has(sig) && !st?.variants?.[c.key]) continue;
    out.push({ key: c.key, label, custom: true, bulba: b || null, tcg: t || null });
  }
  for (const [sig, b] of bulba) {
    let t = tcg.get(sig);
    if (!t) { // TCGplayer "Play! Pokemon Stamp" = Bulbapedia "Reverse Holo Pokémon Play stamp"
      const base = sig.split('+').filter(x => x !== 'reverse').join('+');
      if (base !== sig && reverseTwin(base) === sig && !bulba.has(base)) { t = tcg.get(base); if (t) tcg.delete(base); }
    }
    if (t) tcg.delete(sig);
    out.push({ key: 'b:' + sig, label: b.name, custom: true, bulba: b, tcg: t || null, fromBulba: true });
  }
  for (const [sig, t] of tcg) out.push({ key: 'b:' + sig, label: t.name, custom: true, bulba: null, tcg: t, fromBulba: true });
  // World Championships Deck: TCGplayer names the player, Dex/Bulbapedia the deck. Same version when
  // the player is in the name, or when the card has a single World Championships Deck version.
  for (const t of wcd) {
    const decks = out.filter(v => v.custom && !v.tcg && /world championships? deck/i.test(v.label));
    const same = decks.filter(v => t.player && v.label.toLowerCase().includes(t.player.toLowerCase()));
    const v = same.length === 1 ? same[0] : decks.length === 1 && !same.length ? decks[0] : null;
    if (v) v.tcg = t;
    else {
      const sig = 'wcd:' + (t.player || t.name).toLowerCase().replace(/[^a-z0-9]/g, '');
      const saved = out.find(x => x.key === 'b:' + sig);
      if (saved) saved.tcg = t;
      else out.push({ key: 'b:' + sig, label: `World Championships Deck (${t.player || '?'})`, custom: true, bulba: null, tcg: t, fromBulba: true });
    }
  }
  // Same card under several names: one entry. The checked one stays (else the preferred one, else my own
  // version, else the catalogue one) and gets the TCGplayer price of the group.
  const own = k => !!st?.variants?.[k];
  const sigOfV = v => v.custom ? (v.key.startsWith('b:') ? v.key.slice(2) : versionSig(v.label)) : v.key;
  const merge = (group, { prefer = () => false, label } = {}) => {
    if (!group.length) return null;
    const keep = group.find(v => own(v.key)) ?? group.find(prefer) ?? group.find(v => !v.fromBulba) ?? group[0];
    const t = group.map(v => v.tcg).find(Boolean);
    if (t && keep.custom && !keep.tcg) keep.tcg = t;
    keep.bulba ??= group.map(v => v.bulba).find(Boolean) ?? null;
    if (label) keep.label = label;
    for (const v of group) if (v !== keep && !own(v.key)) out.splice(out.indexOf(v), 1);
    return { keep, t };
  };
  const baseTcg = key => {
    const price = card.tcg?.base?.[key], [p, sub] = (card.tcg?.ref?.[key] ?? '').split('|');
    return price != null ? { price, p: Number(p) || null, sub: sub || null, name: VARIANTS[key] } : null;
  };
  // Base Set 1st Edition = 1st Edition Shadowless; the base « 1st Edition » gets the TCGplayer 1st Edition price.
  const firsts = out.filter(v => v.key === 'firstEdition' || (v.custom && sigOfV(v) === 'first+shadowless'));
  if (firsts.length > 1) {
    const { keep, t } = merge(firsts, { prefer: v => v.key === 'firstEdition' });
    if (t && !keep.custom && card.tcg) { card.tcg.base = { ...card.tcg.base, firstEdition: t.price }; card.tcg.ref = { ...(card.tcg.ref ?? {}), firstEdition: `${t.p}|${t.sub}` }; }
  }
  // EX Team Rocket Returns -> EX Power Keepers: every Reverse Holo has the set logo, so « Expansion Stamp » = « Reverse Holo ».
  if (/^ex(?:[7-9]|1[0-6])-/.test(card.id)) {
    const stamp = v => v.custom && ['expansionstamp', 'expansionstamp+reverse'].includes(sigOfV(v));
    const group = out.filter(v => v.key === 'reverse' || stamp(v));
    if (group.some(stamp)) {
      const { keep } = merge(group, { prefer: v => v.key === 'reverse', label: 'Reverse Holo (logo du set)' });
      if (keep.custom && !keep.tcg) keep.tcg = baseTcg('reverse');
    }
  }
  // Sun & Moon: Cosmos Holo with the set stamp (Toys "R" Us exclusive) is not the booster Reverse Holo.
  // « Expansion Stamp », Bulbapedia's stamped Cosmos and TCGplayer's « Toys "R" Us » are that one card.
  if (/^sm\d/.test(card.id)) {
    const isStamp = v => v.custom && sigOfV(v) === 'expansionstamp';
    const isCosmos = v => v.bulba && /stamp/i.test(v.bulba.note ?? '') && sigOfV(v).split('+').includes('cosmos');
    const group = out.filter(v => isStamp(v) || isCosmos(v) || (v.fromBulba && !v.bulba && sigOfV(v) === 'toysrus'));
    if (group.some(v => isStamp(v) || isCosmos(v))) merge(group, { label: 'Cosmos Holo (tampon du set)' });
  }
  // Checked by hand (data/version-aliases.json): same card, and versions whose existence is not confirmed.
  const is = x => v => v.key === x || v.label === x;
  for (const m of aliasData?.sameCard ?? []) if (m.card === card.id) {
    const group = out.filter(v => m.versions.some(x => is(x)(v)));
    if (group.length > 1) merge(group, { label: m.label });
  }
  for (const u of aliasData?.unconfirmed ?? []) if (u.card === card.id) {
    const v = out.find(is(u.version));
    if (v) { v.unconfirmed = true; v.label += ' (existence non confirmée)'; }
  }
  // Items linked by hand ("C'est la même que…"): a TCGplayer price follows the link.
  for (const l of Object.values(getState().links ?? {})) {
    const v = l.cardId === card.id && l.price != null && out.find(x => x.key === l.key);
    if (v && !v.tcg && (v.custom || card.tcg?.base?.[v.key] == null)) v.tcg = { price: l.price, name: l.what, linked: true };
  }
  return out;
}

// Check/uncheck a version. A Bulbapedia version is saved as a custom version the first time.
export function toggleVersion(card, v) {
  if (v.fromBulba) ensureCustom(card.id, v.key, v.label);
  toggleVariant(card.id, v.key);
}

// Families of special versions, each can be left out of the master set in Settings.
// First matching family wins (e.g. "Jumbo (Expansion Stamp)" is Jumbo).
export const FAMILIES = [
  { id: 'jumbo', label: 'Jumbo', re: /\bjumbo\b/i },
  { id: 'theme', label: 'Cartes de decks normaux identiques à la carte du set', re: /^Deck : /i },
  { id: 'asia', label: 'Cartes non anglaises (Asia Promo…)', re: /\basia\b/i },
  { id: 'misprint', label: 'Erreurs d’impression', re: /misprint|error/i },
  { id: 'wcd', label: 'World Championships Deck / Battle Academy', re: /world championships deck|battle academy/i },
  { id: 'ereader', label: 'Variantes e-Reader (« No e-Reader Logo »)', re: /e-reader/i },
  { id: 'play', label: 'Tampons Play! Pokémon / League / Championships (y compris Staff)',
    re: /play! pok|league|championship|staff|prerelease/i },
  { id: 'stores', label: 'Tampons magasins et événements',
    re: /eb games|gamestop|toys .?r.? us|build-a-bear|burger king|pok[eé]mon center|wizard world|gen ?con|distributor meeting|pok[eé]mon day|calendar|trick or trade|beginner.s session|tcg gym/i },
  { id: 'holo', label: 'Holos spéciaux (Cosmos, Tinsel, Sheen, motifs Poké Ball…)',
    re: /cosmos|tinsel|sheen|sequin|vertical line|ball holo|cracked ice|galaxy|mirror|crosshatch|confetti|water web|mirage|ball pattern|energy symbol/i },
];
export const familyOf = name => FAMILIES.find(f => f.re.test(name))?.id ?? null;
export const isFamilyHidden = v => v.custom && getState().settings.hiddenFamilies.includes(familyOf(v.label));

// A version « existence non confirmée » is hidden until shown by hand (same switch, read the other way round).
export const isVersionHidden = (cardId, v) => v.unconfirmed ? !isVariantHidden(cardId, v.key) && !isOwned(cardId, v.key) : isVariantHidden(cardId, v.key);
export const visibleVersions = card =>
  isHidden(card.id) ? [] : versionsOf(card).filter(v => !isVersionHidden(card.id, v) && !isFamilyHidden(v));

// ---- Prices: TCGplayer (tcgcsv, else pokemontcg.io / TCGdex) > typed by hand > Dex export ----
// { usd, source: 'TCGplayer' | 'manuel' | 'Dex', at? } or null.
export function priceInfo(card, v) {
  const tc = v.custom ? v.tcg?.price : card.tcg?.base?.[v.key] ?? v.tcg?.price;
  if (tc != null) return { usd: tc, source: 'TCGplayer', at: card.tcg?.updated };
  const tp = v.custom ? null : card.prices?.[v.key];
  if (tp != null) return { usd: tp, source: 'TCGplayer' };
  const m = getCardState(card.id)?.prices?.[v.key];
  if (m != null) return { usd: m, source: 'manuel' };
  const st = getState(), d = st.dexPrices?.[card.id]?.[v.key];
  if (d != null) return { usd: d, source: 'Dex', at: st.dex.pricesAt };
  return null;
}
export const priceUSD = (card, v) => priceInfo(card, v)?.usd ?? null;

// ---- Value of what I own ----
// NM value = price above (TCGplayer ≈ Near Mint). Real value = NM × coefficient of the condition (Réglages);
// a graded card uses its price typed by hand (else its NM price). No condition = NM. USD, null if no price at all.
export function versionValue(card, v, o = getCardState(card.id)?.variants?.[v.key]) {
  const p = priceUSD(card, v), graded = o?.condition === 'GRADED' ? o.gradedPrice ?? null : null;
  const coef = getState().settings.conditionCoefficients[o?.condition] ?? 1;
  const nm = p ?? graded;
  if (nm == null) return null;
  return { nm, real: graded ?? (o?.condition === 'GRADED' ? p : p * coef) };
}

// Owned versions of cards (each card once): { nm, real, owned, unpriced } in USD.
export function valueStats(cards) {
  const out = { nm: 0, real: 0, owned: 0, unpriced: 0 }, seen = new Set();
  for (const c of cards) {
    if (seen.has(c.id) || isHidden(c.id)) continue;
    seen.add(c.id);
    const own = getCardState(c.id)?.variants ?? {};
    for (const v of versionsOf(c)) {
      if (!own[v.key]) continue;
      out.owned++;
      const val = versionValue(c, v, own[v.key]);
      if (val) { out.nm += val.nm; out.real += val.real; } else out.unpriced++;
    }
  }
  return out;
}

// ---- Master set: tiers and missing value ----

// "core" or "rare": rare stamps/events (Staff, Championships…), Gold Star cards, or a price above the threshold.
export function tierOfVersion(card, v) {
  if (card.star) return 'rare';
  let t = v.bulba ? v.bulba.tier : v.custom ? tierOf(v.label) : 'core';
  const p = priceUSD(card, v), s = getState().settings;
  if (t === 'core' && p != null && p * s.usdToCad > s.rareAbove) t = 'rare';
  return t;
}

// { core: { owned, total, missingUSD, unpriced }, all: {…} } over unique cards.
export function masterStats(cards) {
  const z = () => ({ owned: 0, total: 0, missingUSD: 0, unpriced: 0 });
  const out = { core: z(), all: z() }, seen = new Set();
  for (const c of cards) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    for (const v of visibleVersions(c)) {
      const own = isOwned(c.id, v.key), p = priceUSD(c, v);
      for (const s of tierOfVersion(c, v) === 'core' ? [out.core, out.all] : [out.all]) {
        s.total++;
        if (own) s.owned++;
        else if (p != null) s.missingUSD += p;
        else s.unpriced++;
      }
    }
  }
  return out;
}

// Things to look at by hand (see resolve.js): [{ id, card, what, reason, sources, cardId? }]
export async function toCheck(dexId, cards) {
  const [cat, tcg] = await Promise.all([loadBulba(dexId).catch(() => null), loadTcg(dexId)]);
  return buildToCheck({ cat, tcg, cards, versionsOf, done: resolved.get(dexId) ?? [] });
}

// { owned, total } following the progress mode setting. Cards are de-duplicated by id
// (a TAG TEAM card in two Pokémon of the same list counts once).
export function progress(cards) {
  const mode = getState().settings.progressMode;
  const seen = new Set();
  let owned = 0, total = 0;
  for (const c of cards) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    const vs = visibleVersions(c);
    if (!vs.length) continue;
    const n = vs.filter(v => isOwned(c.id, v.key)).length;
    if (mode === 'version') { total += vs.length; owned += n; }
    else { total += 1; owned += n > 0 ? 1 : 0; }
  }
  return { owned, total, pct: total ? Math.round(owned / total * 100) : 0 };
}
