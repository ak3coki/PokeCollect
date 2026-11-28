// Builds the Bulbapedia catalogue of one Pokémon. Network access is injected so the same
// code runs in tools/bulba.mjs (Node) and in the app (refresh button).
//   bulba(params, cacheKey) -> MediaWiki API JSON      tcgdex(path) -> TCGdex API JSON
//   tdSets: [{ id, name }] (TCGdex sets kept by the app)   aliases: { bulbaSetName: tcgdexSetId }
import { parsePokemonPage, parseSetSpecials, parseCardImages, isPromoOrigin, isPromoSet, ownSetStamp, deckLinks, normSet, normNum, signature, displayName, tierOf } from './bulba-parse.js';

// manual: data/manual-links.json (notes checked by hand: { bulbapedia: { cardPage: { note: version } } }).
export async function buildCatalogue({ dexId, name, bulba, tcgdex, tdSets, aliases = {}, manual = {}, onProgress }) {
  const wikitext = async title => (await bulba({ action: 'parse', page: title, prop: 'wikitext', redirects: 1 }, 'page ' + title)).parse?.wikitext ?? null;
  const linking = async title => (await bulba({ action: 'query', generator: 'backlinks', gbltitle: title, gbllimit: 'max',
    gblnamespace: 0, prop: 'categories', cllimit: 'max', redirects: 1 }, 'links ' + title)).query?.pages
    ?.map(p => ({ title: p.title, categories: (p.categories ?? []).map(c => c.title.replace(/^Category:/, '')) })) ?? [];

  // Verified aliases (data/bulba-sets.json): "Set | Set link" (half decks share names across kits),
  // "Set #PREFIX" (sub-sets numbered GG…, SV…), or "Set".
  const tcgdexSet = (setName, setLink, num) => {
    const prefix = String(num ?? '').match(/^[A-Z]+/i)?.[0];
    const a = aliases[`${setName} | ${setLink}`] ?? (prefix && aliases[`${setName} #${prefix.toUpperCase()}`]) ?? aliases[setName];
    if (a) return a;
    const m = tdSets.filter(s => normSet(s.name) === normSet(setName));
    return m.length === 1 ? m[0].id : null;
  };
  const setCards = {};
  // Same set + same number; the TCGdex name must also contain the Pokémon (guards against a wrong alias).
  const simple = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const tcgdexCard = async (setId, num) => {
    setCards[setId] ??= (await tcgdex(`sets/${encodeURIComponent(setId)}`)).cards ?? [];
    const m = setCards[setId].filter(c => normNum(c.localId) === normNum(num));
    return m.length === 1 && simple(m[0].name).includes(simple(name)) ? m[0] : null;
  };

  const text = await wikitext(`${name} (TCG)`);
  if (!text) throw new Error(`Page « ${name} (TCG) » introuvable sur Bulbapedia.`);
  const blocks = parsePokemonPage(text);
  const cards = [], toCheck = [], cardPages = {};
  const total = blocks.reduce((n, b) => n + b.prints.length, 0);
  let done = 0;

  for (const b of blocks) {
    const decks = deckLinks(await linking(b.title));
    for (const p of b.prints) {
      onProgress?.(++done, total);
      const label = `${b.name} · ${p.setLink ? `${p.set} (${p.setLink})` : p.set} #${p.num}`;
      let setId = tcgdexSet(p.set, p.setLink, p.num) ?? (p.setLink ? tcgdexSet(p.setLink, '', p.num) : null);
      let card = setId ? await tcgdexCard(setId, p.num) : null;
      // Set name without its year/edition ("McDonald's Collection", "Pokémon Futsal"): the TCGdex sets whose
      // name starts with it; kept only if exactly one of them has this number for this Pokémon.
      if (!setId) {
        const found = [];
        for (const s of tdSets.filter(s => normSet(s.name).startsWith(normSet(p.set)) && normSet(p.set).length > 4)) {
          const c = await tcgdexCard(s.id, p.num);
          if (c) found.push([s.id, c]);
        }
        if (found.length === 1) [[setId, card]] = found;
      }
      const setName = tdSets.find(s => s.id === setId)?.name;
      const entry = {
        title: b.title, name: b.name, star: b.star, tier: b.star ? 'rare' : 'core', set: p.set, setLink: p.setLink, num: p.num,
        tcgdexId: card?.id ?? null,
        card: card ? { id: card.id, localId: card.localId, name: card.name, image: card.image ?? null, setId } : null,
        versions: [],
      };
      // Special prints listed on the set page (stamps, special holos, [Staff]…).
      const setPage = await wikitext(`${p.setLink || p.set} (TCG)`);
      for (const s of setPage ? parseSetSpecials(setPage, p.set, p.num, b.name) : []) {
        let t = [s.marker, s.note].filter(Boolean).join(' ');
        t = manual.bulbapedia?.[b.title]?.[t] ?? t; // checked by hand (see data/manual-links.json)
        if (ownSetStamp(t, setName ?? p.set)) t = `Expansion Stamp (${t})`;
        const sig = signature(t);
        if (!sig && isPromoOrigin(t) && isPromoSet(setId)) continue; // e.g. "Premium Collection" on a promo: the promo itself
        if (!sig) {
          toCheck.push({ card: label, what: t, kind: /stamp/i.test(t) ? 'vague' : 'version', cardId: card?.id ?? null,
            reason: /stamp/i.test(t) ? 'Tampon sans précision' : 'Version non reconnue (aucun mot-clé connu)' });
          continue;
        }
        entry.versions.push({ name: displayName(t), sig, note: t, tier: tierOf(t, b) });
      }
      // Decks linking to this card page: certain when the card has a single English print, or when the
      // World Championships Deck list names the exact print ({{TCG ID|POP Series 6|Piplup|15}}).
      for (const d of decks) {
        const name = d.kind === 'wcd' ? `World Championships Deck: ${d.deck}` : `Deck : ${d.deck}`;
        if (b.prints.length > 1 && d.kind === 'wcd') {
          const list = [...(await wikitext(d.title) ?? '').matchAll(/\{\{TCG ID\|([^|}]*)\|([^|}]*)\|([^|}]*)\}\}/g)]
            .filter(m => m[2].trim() === b.name);
          const isThis = pr => list.some(m => normNum(m[3]) === normNum(pr.num)
            && [pr.set, pr.setLink].filter(Boolean).some(x => normSet(x) === normSet(m[1])));
          if (isThis(p)) { entry.versions.push({ name, sig: signature(name), note: name, tier: b.star ? 'rare' : 'core' }); continue; }
          if (b.prints.some(isThis)) continue; // the deck has another print of this card
        }
        if (b.prints.length > 1) {
          if (d.kind === 'wcd') toCheck.push({ card: label, what: name, kind: 'wcd', cardId: card?.id ?? null, prints: b.prints.length, reason: `La page de carte couvre ${b.prints.length} impressions : impossible de savoir laquelle est dans ce deck` });
          continue; // theme deck reprints are identical to the set card and excluded by default anyway
        }
        entry.versions.push({ name, sig: d.kind === 'wcd' ? signature(name) : 'deck:' + d.deck.toLowerCase(), note: name, tier: b.star ? 'rare' : 'core' });
      }
      entry.versions = [...new Map(entry.versions.map(v => [v.sig, v])).values()];
      // No TCGdex image: picture from the card page, only if its caption names this exact set.
      if (!entry.card?.image) {
        cardPages[b.title] ??= parseCardImages(await wikitext(b.title) ?? '');
        const files = [...new Set(cardPages[b.title]
          .filter(i => i.main ? b.prints.length === 1 : i.set === normSet(p.set) || (p.setLink && i.set === normSet(p.setLink)))
          .map(i => i.file))];
        if (files.length === 1) entry.imageFile = files[0];
      }
      if (!setId) toCheck.push({ card: label, what: 'carte', kind: 'nocard', set: p.set, setLink: p.setLink, num: p.num, reason: `Set « ${p.setLink || p.set} » introuvable dans TCGdex (deck ou set absent)` });
      else if (!card) toCheck.push({ card: label, what: 'carte', kind: 'nocard', set: p.set, setLink: p.setLink, num: p.num, reason: `Numéro ${p.num} introuvable dans le set TCGdex ${setId} (ou nom différent)` });
      cards.push(entry);
    }
  }
  // Image files -> Bulbagarden Archives URLs (50 per request).
  const want = [...new Set(cards.map(c => c.imageFile).filter(Boolean))], urls = {};
  for (let i = 0; i < want.length; i += 50) {
    const part = want.slice(i, i + 50);
    const r = await bulba({ action: 'query', prop: 'imageinfo', iiprop: 'url', titles: part.map(f => 'File:' + f).join('|') }, 'files ' + part.join(' '));
    for (const pg of r.query?.pages ?? []) if (pg.imageinfo?.[0]?.url) urls[pg.title.replace(/^File:/, '').replace(/ /g, '_')] = pg.imageinfo[0].url;
  }
  for (const c of cards) {
    if (c.imageFile) c.image = urls[c.imageFile.replace(/ /g, '_')] ?? null;
    delete c.imageFile;
  }
  return { dexId, name, source: 'Bulbapedia', page: `${name} (TCG)`, fetchedAt: new Date().toISOString(), cards, toCheck };
}
