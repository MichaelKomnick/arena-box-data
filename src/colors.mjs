/**
 * Each card's color, published as `color` so the app doesn't have to work it out.
 *
 * For each card number (all printings of a card share one color), in order:
 *   1. fixes/colors.txt, a list a person keeps for cards the data or picture gets wrong
 *   2. the data: generated energy ("P" = Purple), else activation energy (Events have only that).
 *      Activation energy is sometimes wrong (Chihiro KGR-1-012 says "Red;Purple"), so generated
 *      energy wins.
 *   3. the card picture, when the data has no color: the cost frame (src/color.mjs), else the
 *      energy circles at the bottom right (src/picture.mjs)
 * Action Points have no color.
 *
 * Both picture readings are also compared with the data. Cards a person should look at are
 * returned for the "Cards need a color check" GitHub issue.
 */
import { readFile } from 'node:fs/promises';
import { classify, unpackHist } from './color.mjs';

const ENERGY = { P: 'Purple', R: 'Red', U: 'Blue', B: 'Blue', G: 'Green', Y: 'Yellow' };
const COLOR_NAMES = new Set(Object.values(ENERGY));

/** "UE11BT/RNK-1-097" -> "RNK-1-097" */
export const shortNumber = (number) => String(number).toUpperCase().replace(/\s+/g, '').split('/').pop();

/** Same rule as the app (arena-box src/deck/catalog.ts). */
export const isActionPoint = (c) =>
  c.type === 'Action Point' || /-AP\d+\*?$/i.test(shortNumber(c.number)) || /^action point card/i.test(c.name);

/** The color the data gives for one printing, or undefined. */
export function dataColor(c) {
  const g = ENERGY[String(c.generatedEnergy ?? '').trim()[0]];
  if (g) return g;
  const a = String(c.activationEnergy ?? '').split(/[;,/]/)[0].trim();
  return COLOR_NAMES.has(a) ? a : undefined;
}

/**
 * fixes/colors.txt: one card per line, "<card number> <Color>", anything after # is a note.
 *   RNK-1-097 Red   # I Absolutely Can't Let Myself Lose!
 */
export async function readFixes(path) {
  const text = await readFile(path, 'utf8').catch(() => '');
  const fixes = new Map();
  const problems = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) return;
    const [number, color] = line.split(/\s+/);
    const name = color && color[0].toUpperCase() + color.slice(1).toLowerCase();
    if (!name || !COLOR_NAMES.has(name)) problems.push(`line ${i + 1}: "${raw.trim()}" (expected "<card number> <Red|Blue|Green|Yellow|Purple>")`);
    else fixes.set(shortNumber(number), name);
  });
  return { fixes, problems };
}

/** Most common value, or undefined. */
function mostCommon(values) {
  const n = new Map();
  for (const v of values) if (v) n.set(v, (n.get(v) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/**
 * Sets `color` on every card that has one. `hists` maps image URL -> packed frame histogram;
 * `readings` (optional) maps card id -> picture readings with `circle` (src/details.mjs).
 * Returns the cards to review: { number, name, image, color, reason }.
 */
export function assignColors(cards, hists, fixes, readings) {
  const byNumber = new Map();
  for (const c of cards) {
    const k = shortNumber(c.number);
    byNumber.set(k, [...(byNumber.get(k) ?? []), c]);
  }
  const review = [];
  const counts = { fix: 0, data: 0, picture: 0, none: 0 };
  for (const [number, group] of byNumber) {
    if (group.some(isActionPoint)) continue;
    const pics = group.map((c) => (c.image && hists[c.image] ? { c, ...classify(unpackHist(hists[c.image])) } : null)).filter(Boolean);
    const sure = pics.filter((p) => p.sure);
    const picture = mostCommon(sure.map((p) => p.color));
    const circles = group.map((c) => readings?.get(c.id)?.circle).filter((r) => r?.sure);
    const circle = circles.length && circles.every((r) => r.color === circles[0].color) ? circles[0].color : undefined;
    const sample = sure[0]?.c ?? group[0];
    const entry = (color, reason) => ({ number, name: sample.name, image: sample.image, color, reason });

    let color = fixes.get(number);
    if (color) counts.fix++;
    else {
      color = mostCommon(group.map((c) => ENERGY[String(c.generatedEnergy ?? '').trim()[0]])) ?? mostCommon(group.map(dataColor));
      if (color) {
        counts.data++;
        // Most sure pictures of this card say otherwise (a sure reading needs the black cost number
        // in the frame, so art covering it doesn't count): the data is probably wrong, like
        // Dark Triad BCV-1-032 (Purple, not Blue). The data is kept until a person decides.
        const against = sure.filter((p) => p.color !== color).length;
        const frameAgainst = picture && picture !== color && against > sure.length / 2;
        if (frameAgainst || (circle && circle !== color))
          review.push(entry(color, `data says ${color}, ${[frameAgainst && `the frame looks ${picture}`, circle && circle !== color && `the energy circles look ${circle}`].filter(Boolean).join(' and ')}; using the data until a fix says otherwise (the data may be wrong)`));
      } else if (picture || circle) {
        color = picture ?? circle;
        counts.picture++;
        const both = picture && circle;
        review.push(entry(color, both && picture !== circle ? `no color in the data; the frame looks ${picture}, the energy circles ${circle}` : `no color in the data; read from the ${picture ? 'frame' : 'energy circles'}${both ? ' and the energy circles agree' : ''}`));
      } else {
        counts.none++;
        review.push(entry(null, 'no color in the data, and the picture is unclear'));
      }
    }
    if (color) for (const c of group) c.color = color;
  }
  review.sort((a, b) => a.number.localeCompare(b.number));
  return { review, counts };
}

const FIXES_URL = `https://github.com/${process.env.GITHUB_REPOSITORY ?? 'MichaelKomnick/arena-box-data'}/edit/main/fixes/colors.txt`;

/** Markdown body for the GitHub issue. */
export function reviewMarkdown(review, problems) {
  const lines = [
    'The daily catalog build found cards whose color it is not sure about. It reads the color from the cost frame and from the energy circles at the bottom right of each picture.',
    '',
    `To settle one, add a line to [fixes/colors.txt](${FIXES_URL}) with the card number and its color, for example \`RNK-1-097 Red\`. Adding the line also confirms a picture guess that is right. The card leaves this list on the next build, and this issue closes when the list is empty.`,
    '',
  ];
  if (problems.length) lines.push('**Lines in fixes/colors.txt that could not be read:**', ...problems.map((p) => `- ${p}`), '');
  if (review.length) {
    lines.push('| Card | Name | Color used | Why | Picture |', '| --- | --- | --- | --- | --- |');
    for (const r of review) lines.push(`| ${r.number} | ${r.name.replace(/\|/g, '/')} | ${r.color ?? 'none'} | ${r.reason} | ${r.image ? `[picture](${r.image.replace('_200w', '_in_1000x1000')})` : ''} |`);
  }
  return lines.join('\n') + '\n';
}
