// Small card index for the Cloudflare Worker (alerts, "chez ce vendeur") -> data/alert-cards.json, published on the
// "data" branch with the listings. Only what indexCards() (js/listing-match.js) needs: no prices, nothing about me.
// [{ d: dexId, n: "Torchic", cards: [{ tcgdexId, num, set, name }] }]
import { readFile, writeFile } from 'node:fs/promises';

const names = new Map(JSON.parse(await readFile('data/pokemon.json', 'utf8')).map(([id, n]) => [id, n]));
const out = [];
for (const d of JSON.parse(await readFile('data/tracked.json', 'utf8'))) {
  const cat = await readFile(`data/bulba/${d}.json`, 'utf8').then(JSON.parse).catch(() => null);
  if (!cat || !names.get(d)) continue;
  out.push({ d, n: names.get(d), cards: cat.cards.filter(c => c.tcgdexId && c.num)
    .map(({ tcgdexId, num, set, name }) => ({ tcgdexId, num, set, name })) });
}
await writeFile('data/alert-cards.json', JSON.stringify(out));
console.log(`Index des alertes : ${out.length} Pokémon, ${out.reduce((n, p) => n + p.cards.length, 0)} cartes.`);
