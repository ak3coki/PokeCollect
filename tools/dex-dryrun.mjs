// Dry run of the Dex import: reads the CSV, matches it to TCGdex, prints the report. Changes nothing.
// Usage: node tools/dex-dryrun.mjs path/to/dexcollection.csv
import { readFile } from 'node:fs/promises';
import { parseDex, matchDex, makeSetResolver, versionOf } from '../js/dex-parse.js';

const json = async f => JSON.parse(await readFile(f, 'utf8'));
const rows = parseDex(await readFile(process.argv[2]));
const resolveSet = makeSetResolver(await json('data/dex-sets.json'), await json('data/ptcg-sets.json'));
const getSetCards = async id => {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`https://api.tcgdex.net/v2/en/sets/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error(r.status);
      return (await r.json()).cards;
    } catch (e) { if (i > 4) throw e; }
  }
};
const { matched, unmatched, japanese } = await matchDex(rows, { resolveSet, getSetCards });

const owned = matched.filter(r => r.qty > 0), added = matched.filter(r => r.qty === 0);
const line = r => `${r.id} ${r.name} [${r.variant}]${r.qty > 1 ? ' ×' + r.qty : ''}`;
console.log(`Lignes : ${rows.length}`);
console.log(`\n== Versions possédées importées : ${owned.length} (${new Set(owned.map(r => r.cardId)).size} cartes)`);
const std = owned.filter(r => versionOf(r.variant).key), cus = owned.filter(r => !versionOf(r.variant).key);
console.log(`   standard (N/R/H/1st) : ${std.length} · perso : ${cus.length}`);
cus.forEach(r => console.log('   + ' + line(r)));
owned.filter(r => r.qty > 1).forEach(r => console.log('   qté ' + line(r)));
console.log(`\n== Versions non possédées ajoutées (grises) : ${added.length}`);
console.log(`\n== Non reconnues : ${unmatched.length} (dont ${unmatched.filter(r => r.qty > 0).length} possédées)`);
unmatched.forEach(r => console.log(`   ${r.qty > 0 ? '●' : '○'} ${line(r)} — ${r.reason}`));
console.log(`\n== Japonaises possédées (non importées) : ${japanese.length}`);
japanese.forEach(r => console.log('   ' + line(r) + ' — ' + r.set));
