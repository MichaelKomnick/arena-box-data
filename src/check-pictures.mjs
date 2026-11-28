/**
 * Tests the picture readers (src/picture.mjs, src/details.mjs) against every card whose data
 * already gives the detail (with fixes/details.txt applied): how often a reading is sure, how
 * often a sure reading matches the data, and the cards where they differ (some of those are
 * mistakes in the data). For the
 * readers with a closeness limit, it also shows what other limits would do, to tune them.
 *
 *   npm run check-pictures                     uses cache/picture.json, downloading missing pictures
 *   npm run check-pictures -- --from <folder>  reads pictures from a local folder first (<card id>.jpg)
 *   npm run check-pictures -- --list           also lists every card where they differ
 */
import { readFile, writeFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isActionPoint, shortNumber } from './colors.mjs';
import { circles, fixNumbers, readDetailFixes, readPictures, READERS, withFixes } from './details.mjs';
import { loadPatches } from './picture.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SETS = join(ROOT, 'public', 'v1', 'sets');
const CACHE = join(ROOT, 'cache', 'picture.json');
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);

const cards = [];
for (const f of readdirSync(SETS)) cards.push(...JSON.parse(await readFile(join(SETS, f), 'utf8')).cards);
const todo = cards.filter((c) => c.image && !c.foilOf && !isActionPoint(c));

const cache = JSON.parse(await readFile(CACHE, 'utf8').catch(() => '{}'));
const { fetched, failed } = await loadPatches(todo, cache, { userAgent: 'ArenaBoxData/0.1', fromDir: arg('--from') });
const lines = Object.entries(cache).sort(([a], [b]) => a.localeCompare(b)).map(([url, p]) => `${JSON.stringify(url)}:${JSON.stringify(p)}`);
await writeFile(CACHE, `{\n${lines.join(',\n')}\n}\n`);
console.log(`Pictures: ${fetched} new, ${failed} failed.`);

const t = Date.now();
const { fixes, numbers } = await readDetailFixes(join(ROOT, 'fixes', 'details.txt'));
fixNumbers(todo, numbers);
const readings = readPictures(todo, cache, fixes);
console.log(`Read ${readings.size} pictures in ${((Date.now() - t) / 1000).toFixed(0)}s.\n`);

const checks = {
  ...Object.fromEntries(Object.entries(READERS).map(([k, r]) => [k, r.label])),
  generatedEnergy: (c) => (c.type === 'Event' ? '' : c.generatedEnergy ? circles(c.generatedEnergy) : undefined),
};
for (const [key, label] of Object.entries(checks)) {
  let total = 0, sure = 0, right = 0;
  const wrong = [];
  const byLimit = new Map([0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 1].map((l) => [l, { sure: 0, wrong: 0 }]));
  for (const c of todo) {
    const want = label(withFixes(c, fixes.get(shortNumber(c.number)))); // the details after a person's fixes
    const r = readings.get(c.id)?.[key];
    if (want === undefined || want === null || !r) continue;
    total++;
    if (r.distance !== undefined)
      for (const [l, s] of byLimit)
        if (r.votes === 3 && r.distance <= l) {
          s.sure++;
          if (r.label !== want) s.wrong++;
        }
    if (!r.sure) continue;
    sure++;
    if (r.label === want) right++;
    else wrong.push(`  ${c.number} ${c.name}: data ${JSON.stringify(want)}, picture ${JSON.stringify(r.label)}`);
  }
  console.log(`${key}: ${total} cards; sure ${((100 * sure) / total).toFixed(1)}%, of those ${((100 * right) / sure).toFixed(2)}% match the data (${wrong.length} differ)`);
  if (key in READERS) console.log(`  limit ${READERS[key].maxDistance}. Other limits: ${[...byLimit].map(([l, s]) => `${l}: ${((100 * s.sure) / total).toFixed(1)}% sure, ${s.wrong} differ`).join('; ')}`);
  if (process.argv.includes('--list')) console.log(wrong.join('\n'));
}

let circleSure = 0, circleRight = 0;
for (const c of todo) {
  const r = readings.get(c.id)?.circle;
  if (!r?.sure || !c.color) continue;
  circleSure++;
  if (r.color === c.color) circleRight++;
}
console.log(`circle color: ${circleSure} sure, ${((100 * circleRight) / circleSure).toFixed(2)}% match the card's color`);
