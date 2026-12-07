// Shops report (manual Action "Shops report", or every Monday): per shop and per week, the new opportunities 30 % or
// more under the TCGplayer reference (delivered price), and the share of offers whose price does not follow TCGplayer.
// Reads data/shops-hist.bin (EBAY_DATA_KEY). Prints shop names (public shops) and numbers only.
import { readFile } from 'node:fs/promises';
import { unseal } from '../js/seal.js';
import { shopList } from '../js/shops-list.js';

const hist = await unseal(await readFile('data/shops-hist.bin'), process.env.EBAY_DATA_KEY);
const names = new Map(shopList().map(s => [s.id, s.name]));
const days = Object.keys(hist.stats ?? {}).sort();
if (!days.length) { console.log('Pas encore de données.'); process.exit(0); }
console.log(`Collecte : ${days.length} jours (${days[0]} → ${days[days.length - 1]}).`);
const week = d => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };

// New opportunities (first day seen) per week and shop.
const opp = {};
for (const [key, d] of Object.entries(hist.opp ?? {})) { const s = key.split('|')[0], w = week(d); ((opp[w] ??= {})[s] ??= 0); opp[w][s]++; }
for (const w of Object.keys(opp).sort()) {
  const tot = Object.values(opp[w]).reduce((a, b) => a + b, 0);
  console.log(`\nSemaine du ${w} : ${tot} nouvelles opportunités à −30 % ou plus`);
  for (const [s, n] of Object.entries(opp[w]).sort((a, b) => b[1] - a[1])) console.log(`  ${names.get(s) ?? s} : ${n}`);
}
// Last day: offers in stock, opportunities in stock, prices that do not follow TCGplayer.
const last = hist.stats[days[days.length - 1]];
console.log('\nPar boutique (dernier jour) : en stock · opportunités en stock · prix qui ne suivent pas TCGplayer');
for (const [s, v] of Object.entries(last).sort((a, b) => (b[1][3] ?? 0) - (a[1][3] ?? 0))) {
  const [, , inStock, opp30 = 0, moved = 0, stuck = 0] = v;
  console.log(`  ${names.get(s) ?? s} : ${inStock} · ${opp30} · ${moved ? `${Math.round(stuck / moved * 100)} % (${stuck}/${moved} offres où TCGplayer a bougé de 10 % ou plus)` : 'pas encore mesurable'}`);
}
