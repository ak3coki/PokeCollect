// Dex CSV export: parsing and strict matching to TCGdex cards.
// No browser or store dependency (also used by tools/dex-dryrun.mjs).
//
// A line is used only if ALL three match:
//   1. its set (Id prefix) converts to a TCGdex set through the set tables,
//   2. that set has a card with the same number,
//   3. that card has the same name (ignoring accents, case, δ, spaces/punctuation).
// Anything else goes to "unmatched" with the reason.

export const STANDARD = { 'Normal': 'normal', 'Reverse Holo': 'reverse', 'Holo': 'holo', '1st Edition': 'firstEdition' };

// ---- Reading the file ----
export function decodeText(buf) {
  const b = new Uint8Array(buf);
  if (b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder('utf-16be').decode(b.subarray(2));
  return new TextDecoder('utf-8').decode(b).replace(/^﻿/, '');
}

// CSV with quotes ("" = literal quote). Separator detected from the header line.
export function parseCsv(text) {
  const sep = (text.split('\n', 1)[0].match(/;/g)?.length ?? 0) > 0 ? ';' : ',';
  const rows = []; let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === sep) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(f => f !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some(f => f !== '')) rows.push(row);
  return rows;
}

// "357,74 $US" -> 357.74 (USD only; "—" or another currency -> null)
export function parsePrice(s) {
  const t = String(s ?? '').replace(/[\s\u00a0\u202f]/g, '');
  const m = t.match(/^([\d.,]+)\$US$/);
  if (!m) return null;
  const n = m[1].includes(',') ? m[1].replace(/\./g, '').replace(',', '.') : m[1];
  const v = parseFloat(n);
  return Number.isFinite(v) ? v : null;
}

// -> [{ line, locale, series, set, id, prefix, num, number, name, variant, qty, price }]
export function parseDex(buf) {
  const [header, ...data] = parseCsv(decodeText(buf));
  const col = n => header.indexOf(n);
  const need = ['Locale', 'Set', 'Id', 'Number', 'Name', 'Variant', 'Quantity'];
  if (need.some(n => col(n) < 0)) throw new Error('Ce fichier ne ressemble pas à un export Dex (colonnes manquantes).');
  return data.map((r, i) => {
    const id = r[col('Id')] ?? '';
    const cut = id.lastIndexOf('-');
    return {
      line: i + 2,
      locale: r[col('Locale')], series: r[col('Series')] ?? '', set: r[col('Set')], id,
      prefix: cut > 0 ? id.slice(0, cut) : id, num: cut > 0 ? id.slice(cut + 1) : '',
      number: r[col('Number')], name: r[col('Name')], variant: r[col('Variant')].trim(),
      qty: parseInt(r[col('Quantity')], 10) || 0,
      price: col('Price') >= 0 ? parsePrice(r[col('Price')]) : null,
    };
  });
}

// ---- Matching ----
export const normName = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/δ/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
// "SV001" = "SV1", "007" = "7"
export const normNum = s => String(s).toUpperCase().replace(/\d+/g, d => String(Number(d)));

// Dex set prefix -> list of TCGdex set ids (usually one).
export function makeSetResolver(dexSets, ptcgSets) {
  const rev = {};
  for (const [td, pt] of Object.entries(ptcgSets)) (rev[pt] ??= []).push(td);
  return prefix => dexSets[prefix] ? [dexSets[prefix]] : (rev[prefix] ?? []);
}

/**
 * rows: from parseDex. resolveSet: prefix -> [tcgdexSetId].
 * getSetCards: async tcgdexSetId -> [{ id, localId, name }] (throws if unreachable).
 * manual: { dexId: tcgdexCardId } associations made by hand (trusted).
 * ignored: { dexId: true }.
 */
export async function matchDex(rows, { resolveSet, getSetCards, manual = {}, ignored = {}, onProgress }) {
  const japanese = [], other = [], intl = [];
  for (const r of rows) {
    if (r.locale === 'Japanese') { if (r.qty > 0) japanese.push(r); }
    else if (r.locale === 'International') intl.push(r);
    else other.push(r);
  }
  // Load every needed set once.
  const setIds = [...new Set(intl.filter(r => !manual[r.id]).flatMap(r => resolveSet(r.prefix)))];
  const setCards = {};
  let done = 0;
  const queue = [...setIds];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const s = queue.shift();
      setCards[s] = await getSetCards(s);
      onProgress?.(++done, setIds.length);
    }
  }));

  const matched = [], unmatched = [];
  for (const r of intl) {
    if (ignored[r.id]) continue;
    if (manual[r.id]) { matched.push({ ...r, cardId: manual[r.id], manual: true }); continue; }
    const cands = resolveSet(r.prefix);
    if (!cands.length) { unmatched.push({ ...r, reason: `Set « ${r.set} » (${r.prefix}) absent de la table` }); continue; }
    const byNum = cands.flatMap(s => (setCards[s] ?? []).filter(c => normNum(c.localId) === normNum(r.num)).map(c => ({ ...c, setId: s })));
    if (!byNum.length) { unmatched.push({ ...r, reason: `Numéro ${r.num} introuvable dans le set TCGdex ${cands.join('/')}` }); continue; }
    const ok = byNum.filter(c => normName(c.name) === normName(r.name));
    if (ok.length !== 1) {
      unmatched.push({ ...r, reason: ok.length
        ? `Plusieurs cartes possibles (${ok.map(c => c.id).join(', ')})`
        : `Nom différent : Dex « ${r.name} », TCGdex « ${byNum.map(c => c.name).join(' / ')} »` });
      continue;
    }
    matched.push({ ...r, cardId: ok[0].id });
  }
  for (const r of other) unmatched.push({ ...r, reason: `Langue « ${r.locale} » non gérée` });
  return { matched, unmatched, japanese };
}

export const versionOf = variant => STANDARD[variant] ? { key: STANDARD[variant] } : { custom: variant };
