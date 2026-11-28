// Builds data/dex-sets.json: Dex set prefix -> TCGdex set id, for Dex prefixes that
// the pokemontcg.io table (ptcg-sets.json) can't convert. A prefix is added only when
// its Dex set name equals exactly ONE TCGdex set name (after normalizing).
// Usage: node tools/build-dex-sets.mjs path/to/dexcollection.csv
import { readFile, writeFile } from 'node:fs/promises';
import { parseDex, makeSetResolver } from '../js/dex-parse.js';

const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/&/g, 'and').replace(/black star/g, '').replace(/[^a-z0-9]/g, '');

const rows = parseDex(await readFile(process.argv[2]));
const ptcg = JSON.parse(await readFile('data/ptcg-sets.json', 'utf8'));
const known = JSON.parse(await readFile('data/sets.json', 'utf8'));
// Checked by hand: same set, names too different to match automatically.
const MANUAL = { mep: 'mep' }; // "Mega Evolution Promos" = TCGdex "MEP Black Star Promos"
const out = { ...JSON.parse(await readFile('data/dex-sets.json', 'utf8').catch(() => '{}')), ...MANUAL };
const td = (await (await fetch('https://api.tcgdex.net/v2/en/sets')).json()).filter(s => known[s.id]);
const resolve = makeSetResolver({}, ptcg);

const prefixes = new Map();
for (const r of rows) if (r.locale === 'International') prefixes.set(r.prefix, r.set);
for (const [prefix, name] of prefixes) {
  const viaPtcg = resolve(prefix);
  if (viaPtcg.length) {
    const names = viaPtcg.map(id => td.find(s => s.id === id)?.name);
    if (!names.some(n => n && norm(n) === norm(name))) console.log(`check  ${prefix} "${name}" -> ${viaPtcg} "${names}"`);
    continue;
  }
  const m = td.filter(s => norm(s.name) === norm(name));
  if (m.length === 1) { out[prefix] = m[0].id; console.log(`added  ${prefix} "${name}" -> ${m[0].id} "${m[0].name}"`); }
  else console.log(`none   ${prefix} "${name}" (${m.length} matches)`);
}
await writeFile('data/dex-sets.json', JSON.stringify(out, null, 1));
