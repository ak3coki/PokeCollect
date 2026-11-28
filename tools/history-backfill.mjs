// One-time catch-up of the price history from tcgcsv.com's daily archives (https://tcgcsv.com/faq):
//   https://tcgcsv.com/archive/tcgplayer/prices-YYYY-MM-DD.ppmd.7z  (all categories, ~2-4 MB each, immutable)
// One point per month: 2024-02-08 (first archive), then the 1st of each month until this month (~34 archives).
// Each archive is downloaded once (dates already in data/history/ are skipped), only category 3 (Pokémon) is
// read, and only the products of the tracked Pokémon are kept. Needs 7-Zip (`7z`, preinstalled on GitHub runners).
// Usage: node tools/history-backfill.mjs [--dry]
import { writeFile, readFile, readdir, rm, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { wantedKeys, knownDates, addPoint, priceOfRow } from './history.mjs';

const UA = 'PokeCollect-personal/1.0 (personal card collection tracker)';
const TMP = 'tools/.cache/archive';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const dates = ['2024-02-08'];
for (let d = new Date(Date.UTC(2024, 2, 1)); d <= new Date(); d.setUTCMonth(d.getUTCMonth() + 1)) dates.push(d.toISOString().slice(0, 10));
const have = await knownDates();
const todo = dates.filter(d => !have.has(d));
console.log(`${dates.length} points mensuels, ${todo.length} à télécharger`);
if (process.argv.includes('--dry')) process.exitCode = 0;
else {
  const wanted = await wantedKeys();
  const all = new Set([...wanted.values()].flatMap(s => [...s]));
  console.log(`${all.size} séries de prix suivies`);
  let bytes = 0;
  for (const date of todo) {
    await rm(TMP, { recursive: true, force: true });
    await mkdir(TMP, { recursive: true });
    const url = `https://tcgcsv.com/archive/tcgplayer/prices-${date}.ppmd.7z`;
    let buf = null;
    for (let i = 0; i < 4 && !buf; i++) {
      try {
        const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(120000) });
        if (r.status === 404) break;
        if (!r.ok) throw new Error(r.status);
        buf = Buffer.from(await r.arrayBuffer());
      } catch (e) { console.log(`  ${date}: ${e.message}, nouvel essai`); await sleep(10000 * (i + 1)); }
    }
    if (!buf) { console.log(`${date}: archive absente, ignorée`); continue; }
    bytes += buf.length;
    await writeFile(`${TMP}/a.7z`, buf);
    execFileSync('7z', ['x', '-y', `-o${TMP}`, `${TMP}/a.7z`], { stdio: 'ignore' });
    const root = `${TMP}/${date}/3`, price = new Map();
    for (const gid of await readdir(root).catch(() => [])) {
      let d;
      try { d = JSON.parse(await readFile(`${root}/${gid}/prices`, 'utf8')); } catch { continue; }
      for (const r of Array.isArray(d) ? d : d.results ?? []) {
        const k = `${r.productId}|${r.subTypeName}`, v = priceOfRow(r);
        if (v != null && all.has(k)) price.set(k, v);
      }
    }
    const n = await addPoint(date, price, wanted);
    console.log(`${date}: ${(buf.length / 1e6).toFixed(1)} Mo, ${n} prix gardés`);
    await sleep(2000); // gentle with tcgcsv
  }
  await rm(TMP, { recursive: true, force: true });
  console.log(`Terminé : ${(bytes / 1e6).toFixed(0)} Mo téléchargés`);
}
