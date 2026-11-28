// "À vérifier": items from Bulbapedia, TCGplayer (tcgcsv) and Dex, resolved automatically when certain:
//  1. cross-confirmation: a card missing from the APIs, given with the same set AND number by 2+ sources -> created;
//  2. version dictionary (data/version-aliases.json, applied when the catalogues are built);
//  3. vague stamp ("stamp promo"): attached when TCGplayer or Dex know exactly ONE stamped version of that card;
//  plus World Championships Deck placed by another source, and Dex/Bulbapedia disagreements settled by TCGplayer.
// Whatever is left can be linked by hand ("C'est la même que…").
import { normSet, normNum, signature, reverseTwin, tokensOf, displayName } from './bulba-parse.js';
import { getState, getCardState, mergeDex, updateDex, saveExtraCard, setLink, setVariantHidden } from './store.js';
import { getPokemon, allPokemon, eraOf } from './data.js';
import { versionOf } from './dex-parse.js';

const plainKey = s => normSet(String(s ?? '').replace(/^pok[eé]mon\s+/i, ''));
// Names meaning the same set in different sources (data/version-aliases.json "setNames").
let sameSet = new Map();
export function setSetNames(groups) {
  sameSet = new Map((groups ?? []).flatMap(g => g.map(n => [plainKey(n), plainKey(g[0])])));
}
const strip = s => sameSet.get(plainKey(s)) ?? plainKey(s);
const fullNum = s => String(s ?? '').toUpperCase().replace(/\d+/g, d => String(Number(d))); // "018a/147" -> "18A/147"
const slug = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Dex lines of this Pokémon that the import could not match (name as a word, not a longer species).
function dexRowsOf(name) {
  const re = new RegExp(`(^|[^\\p{L}])${esc(name)}($|[^\\p{L}\\d])`, 'iu');
  const longer = allPokemon().map(p => p.name).filter(n => n !== name && n.length > name.length && re.test(n));
  return (getState().dex.unmatched ?? []).filter(r => {
    let n = r.name; for (const l of longer) n = n.replace(l, ' ');
    return re.test(n);
  });
}

// ---- 1. Cross-confirmation: cards missing from the APIs ----
// Candidates { source, names: [set names], num, … } -> groups with the same number and a shared set name.
export function crossConfirm(dexId, cat, tcg) {
  const name = getPokemon(dexId).name;
  const cands = [];
  for (const t of cat?.toCheck ?? []) if (t.kind === 'nocard') {
    const e = cat.cards.find(c => c.set === t.set && c.num === t.num && !c.tcgdexId);
    cands.push({ source: 'Bulbapedia', names: [t.set, t.setLink].filter(Boolean), num: t.num, setName: t.setLink ? `${t.setLink} : ${t.set}` : t.set, image: e?.image ?? null, item: t });
  }
  for (const t of tcg?.toCheck ?? []) if (t.kind === 'nocard' && t.number && !/N\/A/.test(t.number)) {
    cands.push({ source: 'TCGplayer', names: [t.group], num: t.number, setName: t.group, image: t.image, prices: t.prices, published: t.published, item: t });
  }
  for (const r of dexRowsOf(name)) {
    cands.push({ source: 'Dex', names: [r.set, ...r.set.split(':').map(s => s.trim())], num: r.number || r.num, setName: r.set, row: r, item: r });
  }
  // Union of candidates sharing number + a set name.
  const groups = [];
  for (const c of cands) {
    const keys = new Set(c.names.map(strip).filter(k => k.length > 3));
    const g = groups.find(g => normNum(g.num) === normNum(c.num) && [...keys].some(k => g.keys.has(k)));
    if (g) { g.items.push(c); keys.forEach(k => g.keys.add(k)); } else groups.push({ num: c.num, keys, items: [c] });
  }
  const created = [], extras = Object.values(getState().extraCards ?? {}).filter(e => e.dexId === dexId);
  for (const g of groups) {
    const sources = [...new Set(g.items.map(c => c.source))];
    if (sources.length < 2) {
      // Created earlier (e.g. with Dex lines that are now merged): still resolved.
      const old = extras.find(e => normNum(e.number) === normNum(g.num) && e.keys?.some(k => g.keys.has(k)));
      if (old) created.push({ card: old, items: g.items });
      continue;
    }
    const b = g.items.find(c => c.source === 'Bulbapedia'), t = g.items.find(c => c.source === 'TCGplayer');
    const d = g.items.filter(c => c.source === 'Dex');
    const setName = (b ?? d[0] ?? t).setName;
    const localId = String(normNum(g.num));
    const setId = 'x-' + slug(setName);
    const id = `${setId}-${localId}-${slug(name)}`;
    const date = t?.published ?? '';
    const card = {
      id, dexId, name, localId, setId, setName, image: null, bulbaImage: b?.image ?? t?.image ?? null,
      date, year: date.slice(0, 4), era: eraOf('', date), synthetic: true, sources,
      tcgBase: t?.prices ?? null, number: g.num, keys: [...g.keys],
    };
    // Other TCGplayer products of the same number and set size (e.g. "General Mills Promo"): its versions.
    const num = fullNum((b ?? t ?? d[0]).num);
    const more = (tcg?.toCheck ?? []).filter(x => x.kind === 'nocard' && !g.items.some(i => i.item === x) && fullNum(x.number) === num && signature(x.extra ?? ''));
    card.tcgVersions = more.map(x => ({ sig: signature(x.extra), name: displayName(x.extra), p: x.productId, price: Object.values(x.prices ?? {})[0] ?? null }));
    g.items.push(...more.map(x => ({ source: 'TCGplayer', item: x })));
    const old = extras.find(e => e.id === id);
    if (old) card.sources = [...new Set([...old.sources, ...sources])];
    saveExtraCard(card);
    // Dex lines of this card: merged like a manual association, then gone from "non reconnues".
    if (d.length) {
      const rows = d.map(c => c.row);
      updateDex({ manual: { ...getState().dex.manual, ...Object.fromEntries(rows.map(r => [r.id, id])) } });
      mergeDex(rows.map(r => ({ cardId: id, v: versionOf(r.variant), qty: r.qty, price: r.price })), {});
      const ids = new Set(rows.map(r => r.id));
      updateDex({ unmatched: getState().dex.unmatched.filter(r => !ids.has(r.id)) });
    }
    created.push({ card, items: g.items });
  }
  return created;
}

// ---- To check: every item with its sources, minus what is resolved ----
// Stamped = a version with a stamp/event word (not a holo pattern, deck, jumbo…).
const NOT_STAMP = new Set(['reverse', 'jumbo', 'noereader', 'misprint', 'asia', 'shadowless', 'cosmos', 'sheen', 'crosshatch',
  'tinsel', 'sequin', 'crackedice', 'confetti', 'mirror', 'waterweb', 'mirage', 'lineholo', 'pokeball', 'masterball',
  'friendball', 'loveball', 'greatball', 'ultraball', 'quickball', 'duskball', 'energypattern']);
const HOLO_PATTERN = new Set([...NOT_STAMP].filter(t => !['jumbo', 'noereader', 'misprint', 'asia', 'shadowless'].includes(t)));
const isStamped = label => { const s = signature(label); return !!s && !/^(wcd|ba|deck):/.test(s) && tokensOf(label).some(t => !NOT_STAMP.has(t)); };

export function buildToCheck({ cat, tcg, cards, versionsOf, done }) {
  const items = [], byId = new Map(cards.map(c => [c.id, c]));
  const cardLabel = c => `${c.name} · ${c.setName ?? c.setId} #${c.localId}`;
  const resolvedBy = new Set(done.flatMap(x => x.items.map(i => i.item)));
  const links = getState().links ?? {};

  for (const t of cat?.toCheck ?? []) {
    if (resolvedBy.has(t)) continue;
    const id = `b:${t.card}:${t.what}`;
    const card = t.cardId && byId.get(t.cardId);
    // 3. vague stamp: the card's only stamped version known to TCGplayer or Dex.
    if (t.kind === 'vague' && card) {
      const stamped = versionsOf(card).filter(v => v.custom && (v.tcg || !v.key.startsWith('b:')) && isStamped(v.label));
      if (stamped.length === 1) continue;
    }
    // World Championships Deck: resolved when TCGplayer or Dex put a WCD on one of this Pokémon's cards.
    if (t.kind === 'wcd' && cards.some(c => versionsOf(c).some(v => /world championships? deck/i.test(v.label) && (v.tcg || !v.key.startsWith('b:'))))) continue;
    items.push({ id, card: t.card, what: t.what, reason: t.reason, sources: ['Bulbapedia'], cardId: t.cardId ?? null });
  }
  for (const t of tcg?.toCheck ?? []) {
    if (resolvedBy.has(t)) continue;
    items.push({ id: `t:${t.productId}`, card: `${t.group}${t.number ? ' #' + t.number : ''}`, what: t.product, reason: t.reason,
      sources: ['TCGplayer'], cardId: t.cardId ?? null, price: Object.values(t.prices ?? {})[0] ?? null,
      sub: Object.keys(t.prices ?? {})[0] ?? null, label: t.label ?? t.product });
  }
  // Dex versions that Bulbapedia puts on another card: settled when TCGplayer agrees with Dex.
  const where = new Map();
  for (const c of cards) for (const v of c.bulba ?? []) (where.get(v.sig) ?? where.set(v.sig, []).get(v.sig)).push(c);
  for (const c of cards) {
    for (const x of getCardState(c.id)?.custom ?? []) {
      // Holo patterns (Cosmos, Tinsel…) exist on many prints: only stamps/events can be "on the wrong card".
      const sig = x.key.startsWith('b:') || tokensOf(x.name).every(t => HOLO_PATTERN.has(t)) ? null : signature(x.name);
      const twin = reverseTwin(sig), same = v => v.sig === sig || (twin && v.sig === twin);
      const elsewhere = sig && !(c.bulba ?? []).some(same) && [...(where.get(sig) ?? []), ...(where.get(twin) ?? [])].filter(o => o.id !== c.id);
      if (!elsewhere?.length) continue;
      if ((c.tcg?.versions ?? []).some(v => v.sig === sig)) continue; // TCGplayer sells it on this card too: Dex is right
      // TCGplayer agrees with Bulbapedia, and you don't own Dex's copy: Dex's version is a mistake, hidden.
      if (!getCardState(c.id)?.variants?.[x.key] && elsewhere.some(o => (o.tcg?.versions ?? []).some(v => v.sig === sig))) {
        setVariantHidden(c.id, x.key, true);
        continue;
      }
      items.push({ id: `d:${c.id}:${x.key}`, card: cardLabel(c), what: x.name, cardId: c.id, sources: ['Dex', 'Bulbapedia'],
        reason: `Dex la met sur cette carte, Bulbapedia sur ${elsewhere.map(o => `${o.setId} #${o.localId}`).join(', ')}` });
    }
  }
  return items.filter(i => !links[i.id]);
}

// "C'est la même que…": link an item to an existing version (a TCGplayer item also brings its price).
export const linkItem = (item, cardId, key) => setLink(item.id, { cardId, key, price: item.price ?? null, sub: item.sub ?? null, what: item.what });
