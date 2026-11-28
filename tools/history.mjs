// Price history of the tracked Pokémon's TCGplayer products -> data/history/<dexId>.json
//   { dates: ["2024-02-08", …], s: { "<productId>|<subTypeName>": [price | null per date] } }   (USD, market price)
// Which products: the ones data/tcgcsv/<dexId>.json ties to a card version (base "ref", versions "p" + "sub"/"subs").
// Points: one per month in the past (tools/history-backfill.mjs, run once), then one per day (tools/tcgcsv.mjs).
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';

const DIR = 'data/history';
const json = async (f, d) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return d; } };

// dexId -> Set of "pid|sub" keys
export async function wantedKeys() {
  const out = new Map();
  for (const f of await readdir('data/tcgcsv')) {
    if (!/^\d+\.json$/.test(f)) continue;
    const d = await json(`data/tcgcsv/${f}`, { cards: {} }), keys = new Set();
    for (const e of Object.values(d.cards)) {
      for (const k of Object.values(e.ref ?? {})) keys.add(k);
      for (const v of e.versions ?? []) {
        if (v.p && v.sub) keys.add(`${v.p}|${v.sub}`);
        for (const sub of Object.keys(v.subs ?? {})) keys.add(`${v.p}|${sub}`);
      }
    }
    out.set(d.dexId, keys);
  }
  return out;
}

export const priceOfRow = r => { const p = r.marketPrice ?? r.midPrice; return p == null ? null : Math.round(p * 100) / 100; };

// Dates already present (in any history file).
export async function knownDates() {
  const all = new Set();
  try { for (const f of await readdir(DIR)) for (const d of (await json(`${DIR}/${f}`, { dates: [] })).dates) all.add(d); } catch {}
  return all;
}

// Adds one date to every history file. price: "pid|sub" -> USD (Map). Keeps dates sorted; replaces a date already there.
export async function addPoint(date, price, wanted) {
  await mkdir(DIR, { recursive: true });
  let n = 0;
  for (const [dexId, keys] of wanted) {
    const file = `${DIR}/${dexId}.json`, h = await json(file, { dates: [], s: {} });
    let i = h.dates.indexOf(date);
    if (i < 0) {
      i = h.dates.findIndex(d => d > date); if (i < 0) i = h.dates.length;
      h.dates.splice(i, 0, date);
      for (const a of Object.values(h.s)) a.splice(i, 0, null);
    }
    for (const k of keys) {
      const p = price.get(k) ?? null;
      if (p == null && !h.s[k]) continue;
      (h.s[k] ??= h.dates.map(() => null))[i] = p;
      if (p != null) n++;
    }
    // Compact: one series per line.
    await writeFile(file, '{"dates":' + JSON.stringify(h.dates) + ',"s":{\n'
      + Object.entries(h.s).map(([k, a]) => JSON.stringify(k) + ':' + JSON.stringify(a)).join(',\n') + '\n}}\n');
  }
  return n;
}
