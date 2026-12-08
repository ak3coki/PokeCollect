// Duplicate detector for a card's version list: two entries that are probably the same physical card.
// Used by the version audit (tools/version-audit.mjs) on the versions the app synced, and by the tests.
import { versionSig } from './version-rules.js';
import { holoSig } from './bulba-parse.js';

// Signature with the holo pattern kept: "Play! Pokémon" and "Play! Pokémon (Cosmos Holo)" are two cards.
const fullSig = label => {
  const s = versionSig(label);
  if (!s || s.includes(':')) return s;
  return [...new Set([...s.split('+'), ...(holoSig(label)?.split('+') ?? [])])].sort().join('+');
};

const BASE = { normal: '', holo: 'holo', reverse: 'reverse', firstEdition: 'first' };
// Holo patterns: "Cosmos Holo" and "Reverse Holo (Cosmos)" are two real prints, never flagged.
const PATTERN = /^(?:cosmos|sheen|crosshatch|tinsel|sequin|crackedice|confetti|mirror|waterweb|mirage|\w+ball|energypattern)$/;

// versions: [{ key, label, custom }] -> [{ kind, a, b }] (a, b = labels)
export function findDups(versions) {
  const sigOf = v => !v.custom && v.key in BASE ? BASE[v.key]
    : v.key.startsWith('b:') ? v.key.slice(2)
    : fullSig(v.label) ?? ({ 'reverse holo': 'reverse', holo: 'holo', normal: '', normale: '' }[v.label.trim().toLowerCase()] ?? '?' + v.label);
  const list = versions.map(v => ({ v, s: sigOf(v), t: sigOf(v).split('+').filter(Boolean) }));
  const out = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const A = list[i], B = list[j];
    if (/^(?:deck|wcd|ba):/.test(A.s) || /^(?:deck|wcd|ba):/.test(B.s)) { if (A.s === B.s) out.push({ kind: 'même version', a: A.v.label, b: B.v.label }); continue; }
    if (!A.v.custom && !B.v.custom) continue; // Normale / Reverse holo / Holo of the card itself
    // Hint only (not counted as sure): my version priced like another one's TCGplayer product (Dex points at that product).
    const [P, Q] = A.v.ref ? [A, B] : [B, A];
    if (P.v.ref && !Q.v.ref && Q.v.custom && P.v.usd >= 1 && Q.v.usd >= 1 && Math.abs(P.v.usd - Q.v.usd) <= P.v.usd * 0.005)
      out.push({ kind: 'même prix, à confirmer', hint: true, a: A.v.label, b: B.v.label });
    if (A.s === B.s) { out.push({ kind: A.v.custom && B.v.custom ? 'même version' : 'répète une version de base', a: A.v.label, b: B.v.label }); continue; }
    const diff = [...A.t.filter(x => !B.t.includes(x)), ...B.t.filter(x => !A.t.includes(x))];
    const rest = A.t.filter(x => x !== 'reverse');
    // Same stamp with and without "Reverse" (Play! Pokémon / Reverse Holo Play! Pokémon), but not No e-Reader Normal/Reverse.
    if (diff.length === 1 && diff[0] === 'reverse' && rest.length && rest.some(x => !PATTERN.test(x)) && !rest.includes('noereader'))
      out.push({ kind: 'ne diffèrent que par « Reverse »', a: A.v.label, b: B.v.label });
    // A stamp version beside the plain reverse, when the label has no other word (EX-era "Expansion Stamp").
    else if (A.t.length + B.t.length === 2 && diff.includes('reverse') && diff.includes('expansionstamp'))
      out.push({ kind: 'Expansion Stamp à côté de la Reverse', a: A.v.label, b: B.v.label });
  }
  return out;
}

