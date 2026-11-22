/**
 * Tests the picture color check (src/color.mjs) against every card whose color the data
 * already gives, and prints how often it agrees, per color, plus the cards it got wrong.
 *
 *   npm run check-colors                     uses cache/color.json, downloading missing pictures
 *   npm run check-colors -- --from <folder>  reads pictures from a local folder first
 */
import { readFile, writeFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, COLORS, loadHistograms, unpackHist } from './color.mjs';
import { dataColor, isActionPoint } from './colors.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SETS = join(ROOT, 'public', 'v1', 'sets');
const CACHE = join(ROOT, 'cache', 'color.json');
const from = process.argv.includes('--from') ? process.argv[process.argv.indexOf('--from') + 1] : undefined;

const cards = [];
for (const f of readdirSync(SETS)) cards.push(...JSON.parse(await readFile(join(SETS, f), 'utf8')).cards);
const known = cards.filter((c) => c.image && !isActionPoint(c) && dataColor(c));

const cache = JSON.parse(await readFile(CACHE, 'utf8').catch(() => '{}'));
const { fetched, failed } = await loadHistograms(new Set(known.map((c) => c.image)), cache, { userAgent: 'ArenaBoxData/0.1', fromDir: from });
await writeFile(CACHE, JSON.stringify(Object.fromEntries(Object.entries(cache).sort()), null, 1) + '\n');
console.log(`Pictures: ${fetched} new, ${failed} failed.\n`);

const confusion = Object.fromEntries(COLORS.map((c) => [c, Object.fromEntries([...COLORS, 'none'].map((x) => [x, 0]))]));
let sure = 0, sureRight = 0, all = 0, right = 0;
const wrong = [];
for (const c of known) {
  if (!cache[c.image]) continue;
  const truth = dataColor(c);
  const r = classify(unpackHist(cache[c.image]));
  all++;
  confusion[truth][r.color ?? 'none']++;
  if (r.color === truth) right++;
  if (r.sure) {
    sure++;
    if (r.color === truth) sureRight++;
    else wrong.push(`${c.number}  ${c.name}  data: ${truth}  picture: ${r.color} (${Math.round(r.share * 100)}%, ${r.pixels} px)  ${c.image}`);
  }
}
const pct = (a, b) => `${((100 * a) / Math.max(b, 1)).toFixed(2)}%`;
console.log(`Cards with a known color: ${all}`);
console.log(`Picture agrees with the data: ${right} (${pct(right, all)})`);
console.log(`Sure results: ${sure} (${pct(sure, all)} of cards), of which right: ${sureRight} (${pct(sureRight, sure)})\n`);
console.log('Data color -> picture color:');
console.log(['', ...COLORS, 'none'].map((x) => x.padStart(8)).join(''));
for (const t of COLORS) console.log([t, ...[...COLORS, 'none'].map((x) => confusion[t][x])].map((x) => String(x).padStart(8)).join(''));
console.log(`\nSure but different from the data (${wrong.length}):`);
for (const w of wrong) console.log('  ' + w);
