/**
 * The card details the app relies on (cost, AP, BP, energy made, trigger), checked and corrected
 * before publishing. TCGplayer's data sometimes leaves one out (Puhat HTR-1-014 had no energy
 * cost) or gets one wrong (Nagisa Chiba CGH-1-021 says AP 2; the card says 1).
 *
 * For each card number (all printings of a card share its details), per detail:
 *   1. fixes/details.txt, a list a person keeps: a value, or "none" for a card that really has none.
 *      A line also confirms a value, which takes the card off the list.
 *   2. the data; a printing missing a detail another printing of the same card has gets it
 *      from that printing (alt arts like Woo Jinchul SLG-1-004 R* lack some)
 *   3. the card picture (src/picture.mjs), when the data has nothing. A missing energy cost
 *      the picture can't read is 0 (what a missing cost almost always means).
 * The picture is also compared with the data. Every card a person should look at goes to the
 * "Cards need a details check" GitHub issue: a detail filled from the picture or assumed, the
 * picture disagreeing with the data (the data is kept), or a detail nobody could give.
 * Action Points have none of these details and aren't checked.
 */
import { readFile } from 'node:fs/promises';
import { isActionPoint, shortNumber } from './colors.mjs';
import { hueColor } from './color.mjs';
import { circleColor, nearest, normalized, unpackPatches } from './picture.mjs';

/** Names used in fixes/details.txt -> keys in the published cards, with the values allowed. */
const FIELDS = {
  type: { key: 'type', valid: /^(Character|Event|Site)$/, example: 'Character, Event or Site' },
  energy: { key: 'energy', valid: /^\d+$/, example: 'a number, like 0' },
  ap: { key: 'ap', valid: /^\d+$/, example: 'a number, like 1' },
  bp: { key: 'bp', valid: /^\d+[+\-±]?$/, example: 'a number, like 3000 or 3000+' },
  generated: { key: 'generatedEnergy', valid: /^[PRUBGY]+\+?$/, example: 'energy letters, like PP or U+' },
  activation: { key: 'activationEnergy', valid: /^(Red|Blue|Green|Yellow|Purple)(;(Red|Blue|Green|Yellow|Purple))*$/, example: 'a color, like Blue' },
  trigger: { key: 'trigger', valid: /\S/, example: 'its trigger text, like [Draw] Draw a card.' },
};
const NAME_OF = Object.fromEntries(Object.entries(FIELDS).map(([name, f]) => [f.key, name]));

/** What each type of card should have. */
const EXPECTED = {
  Character: ['energy', 'ap', 'bp', 'generatedEnergy', 'activationEnergy'],
  Event: ['energy', 'ap', 'activationEnergy'],
  Site: ['energy', 'ap', 'generatedEnergy', 'activationEnergy'],
};

/** The energy letter for each color ("U" is blue: TCGplayer uses both U and B). */
const LETTER = { Purple: 'P', Red: 'R', Blue: 'U', Green: 'G', Yellow: 'Y' };

const has = (v) => v != null && String(v).trim() !== '';

/** "blue" -> "Blue", "pp" -> "PP": the form the data uses. */
function tidy(name, value) {
  if (name === 'generated') return value.toUpperCase();
  if (name === 'activation' || name === 'type') return value.split(';').map((v) => v[0].toUpperCase() + v.slice(1).toLowerCase()).join(';');
  return value;
}

/**
 * fixes/details.txt: one detail per line, "<card number> <detail> <value>", anything after # is a
 * note. The value "none" says the card really has none (it leaves the issue's list).
 *   HTR-1-014 energy 0          # Puhat
 *   BLC-1-081 generated none    # Kenpachi makes no energy
 */
export async function readDetailFixes(path) {
  const text = await readFile(path, 'utf8').catch(() => '');
  const fixes = new Map();
  /** One printing (TCGplayer product id) -> its real card number, for printings filed under another card's. */
  const numbers = new Map();
  const problems = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) return;
    const [number, name, ...rest] = line.split(/\s+/);
    const value = rest.join(' ');
    const bad = (why) => problems.push(`line ${i + 1}: "${raw.trim()}" (${why})`);
    if (String(name).toLowerCase() === 'number') {
      if (!/^\d+$/.test(number)) return bad('a number line starts with the printing\'s TCGplayer product id (the number in its TCGplayer link)');
      if (!/^[A-Z0-9]+\/[A-Z0-9]+-\d+-[A-Z0-9]+\*?$/i.test(value)) return bad('the card number should look like UEPR/BLC-2-032');
      return void numbers.set(number, value.toUpperCase());
    }
    const field = FIELDS[String(name).toLowerCase()];
    if (!field) return bad(`the detail must be one of: ${Object.keys(FIELDS).join(', ')}`);
    if (!value) return bad(`no value; use ${field.example}, or none`);
    const fixed = value.toLowerCase() === 'none' ? null : tidy(name.toLowerCase(), value);
    if (fixed === null && field.key === 'type') return bad('every card has a type');
    if (fixed !== null && !field.valid.test(fixed)) return bad(`${name} should be ${field.example}, or none`);
    const k = shortNumber(number);
    fixes.set(k, { ...fixes.get(k), [field.key]: fixed });
  });
  return { fixes, numbers, problems };
}

/** Moves printings filed under the wrong card number to their real one (fixes/details.txt "number" lines). */
export function fixNumbers(cards, numbers) {
  let moved = 0;
  for (const c of cards) {
    const to = numbers.get(c.foilOf ?? c.id);
    if (to && c.number !== to) (c.number = to), moved++;
  }
  return moved;
}

/**
 * A card's name without what's in parentheses or after " - ": "Rukia Kuchiki (034) (Winner)" ->
 * "rukia kuchiki", "Intruder Elimination System - Release Event" -> "intruder elimination system".
 */
const baseName = (name) => String(name).replace(/\s*\([^)]*\)/g, '').replace(/\s+-\s+.*$/, '').trim().toLowerCase();

/** Most common value, or undefined. */
function mostCommon(values) {
  const n = new Map();
  for (const v of values) if (has(v)) n.set(v, (n.get(v) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** Energy made as the picture shows it: circles and the ⊕, without color ("UU+" -> "OO+", none -> ""). */
export const circles = (generated) => (has(generated) ? 'O'.repeat(generated.replace(/\+$/, '').length) + (generated.endsWith('+') ? '+' : '') : '');

/** A trigger's kind from its text: "[Draw] Draw a card." -> "Draw" (some data writes "[FINAL]"). */
export const triggerKind = (text) => {
  const m = /^\[(\w+)/.exec(String(text ?? ''));
  return m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : undefined;
};

/** A BP without its sign: "3500+" -> "3500". */
const bpNumber = (bp) => String(bp).replace(/[+\-±]$/, '');
/** A BP's sign: "+", "-", "±", or "none". */
const bpSignOf = (bp) => /[+\-±]$/.exec(String(bp))?.[0] ?? 'none';

/**
 * The picture readers (src/picture.mjs): the region each reads, what a known card's picture shows
 * (from its data), and how close a match must be to count as sure (set with check-pictures:
 * where wrong sure readings become rare). perLabel evens out the comparison set, so a rare value
 * (a cost of 8, a BP of 4000-) isn't crowded out by thousands of common ones (3, 4000+).
 */
export const READERS = {
  // The cost frame's shape tells the type: a hexagon (Character), diamond (Event) or square (Site).
  type: { region: 'energy', label: (c) => c.type, maxDistance: 0.6 },
  energy: { region: 'energy', label: (c) => c.energy, maxDistance: 0.4 },
  costDigits: { region: 'costDigits', label: (c) => c.energy, maxDistance: 0.6, perLabel: 300 },
  bpLead: { region: 'bpLead', label: (c) => (c.type === 'Character' && has(c.bp) ? bpNumber(c.bp).slice(0, 2) : undefined), maxDistance: 0.6 },
  bpSign: { region: 'bpSign', label: (c) => (c.type === 'Character' && has(c.bp) ? bpSignOf(c.bp) : undefined), maxDistance: 0.6, perLabel: 150 },
  ap: { region: 'ap', label: (c) => c.ap, maxDistance: 0.6 },
  bp: { region: 'bp', label: (c) => (c.type === 'Character' ? c.bp : undefined), maxDistance: 0.4 },
  trigger: { region: 'trigger', label: (c) => (c.type ? (has(c.trigger) ? 'yes' : 'no') : undefined), maxDistance: 0.6 },
  triggerKind: { region: 'triggerKind', label: (c) => (c.type ? (triggerKind(c.trigger) ?? 'none') : undefined), maxDistance: 0.6 },
};
/**
 * Puts the close-up readings together with the whole ones. The cost counts only when the close-up
 * of the number is sure and the whole frame doesn't say otherwise (8 and 3, 3 and 2 look alike in
 * either alone). The BP's sign comes from its close-up when that's sure, and its first two digits
 * must match their close-up (3500 and 2500 look alike in the whole BP).
 */
function combine(o) {
  const { energy: frame, costDigits: digits, bp, bpLead: lead, bpSign: sign } = o;
  if (digits) o.energy = { ...digits, sure: digits.sure && !(frame.sure && frame.label !== digits.label) };
  if (bp?.label) {
    const number = bpNumber(bp.label);
    const signLabel = sign?.sure ? sign.label : bpSignOf(bp.label);
    const leadOk = !(lead?.sure && number.slice(0, 2) !== lead.label);
    o.bp = { ...bp, label: number + (signLabel === 'none' ? '' : signLabel), sure: bp.sure && leadOk };
  }
}

/** What each energy circle position shows on a known card: O a circle, + the ⊕, - nothing. */
function slotLabels(c) {
  if (c.type === 'Event') return ['-', '-', '-', '-'];
  if (!has(c.generatedEnergy)) return undefined;
  const pattern = circles(c.generatedEnergy);
  return [0, 1, 2, 3].map((i) => (pattern[i] === 'O' ? 'O' : pattern[i] === '+' ? '+' : '-'));
}
const SLOT_MAX_DISTANCE = 0.6;

/** A card with a person's fixes applied (null: the card has none), so pictures learn from corrected details. */
export function withFixes(c, fix) {
  if (!fix) return c;
  const out = { ...c };
  for (const [k, v] of Object.entries(fix)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

/**
 * Reads every card's picture: per card id, { [reader]: { label, sure } }, `generatedEnergy`
 * (circles as "OO+", "" for none) and `circle`, the energy circle's color. patches: image URL ->
 * packed patches (cache/picture.json). Readings come from cards whose data gives the detail,
 * never a printing of the same number. fixes (from readDetailFixes) correct what the data says
 * before it's used to read other cards.
 */
export function readPictures(cards, patches, fixes = new Map()) {
  const rows = cards
    .filter((c) => !c.foilOf && !isActionPoint(c) && patches[c.image])
    .map((c) => ({ c, known: withFixes(c, fixes.get(shortNumber(c.number))), p: unpackPatches(patches[c.image]), group: shortNumber(c.number) }));
  const out = new Map(rows.map((r) => [r.c.id, {}]));
  const read = (key, region, label, options) => {
    const all = rows.map((r) => ({ id: r.c.id, group: r.group, label: label(r.known), vec: normalized(r.p[region]) }));
    nearest(all.filter((r) => r.label !== undefined && r.label !== null), all, options).forEach((res, i) => (out.get(all[i].id)[key] = res));
  };
  for (const [key, { region, label, maxDistance, perLabel }] of Object.entries(READERS)) read(key, region, label, { maxDistance, perLabel });
  // Energy circles: each position on its own (all positions share one comparison set, so a ⊕ in
  // any position is learned from every ⊕).
  const slots = rows.flatMap((r) => [0, 1, 2, 3].map((i) => ({ id: r.c.id, i, group: r.group, label: slotLabels(r.known)?.[i], vec: Float32Array.from(r.p[`slot${i}`], (v) => v / 255) })));
  const slotReads = nearest(slots.filter((s) => s.label), slots, { maxDistance: SLOT_MAX_DISTANCE, perLabel: 3000 });
  slots.forEach((s, j) => ((out.get(s.id).slots ??= [])[s.i] = slotReads[j]));
  for (const r of rows) {
    const o = out.get(r.c.id);
    combine(o);
    const labels = o.slots.map((s) => s.label);
    const n = labels.indexOf('O') === 0 ? labels.findIndex((l) => l !== 'O') : 0;
    const count = n === -1 ? 4 : n;
    const plus = labels[count] === '+';
    // Sure when every position up to the first empty one is sure and the rest are empty.
    const sure = o.slots.every((s) => s.sure) && labels.slice(count + (plus ? 1 : 0)).every((l) => l === '-');
    o.generatedEnergy = { label: 'O'.repeat(count) + (plus ? '+' : ''), sure };
    delete o.slots;
    o.circle = sure && count ? circleColor(r.p.circle, hueColor) : { color: null, sure: false };
  }
  return out;
}

/** What a group of printings' pictures agree on: the value every sure reading gives, or undefined. */
function pictureSays(group, readings, key) {
  const sure = group.map((c) => readings?.get(c.id)?.[key]).filter((r) => r?.sure);
  const values = new Set(sure.map((r) => r.label));
  return sure.length && values.size === 1 ? sure[0].label : undefined;
}

/** Which printing a card is, as the issue names it: "Kaiju No. 8 (055) (Winner) [UEPR]". */
const printing = (c) => `${c.name} [${c.number.split('/')[0]}]`;

/** A detail's value as the issue shows it. */
const shown = (key, v) => {
  if (key !== 'generatedEnergy') return v;
  const n = v.replace('+', '').length;
  return `${n ? `${n} circle${n === 1 ? '' : 's'}` : 'no circles'}${v.endsWith('+') ? ' and a ⊕' : ''}`;
};

/**
 * Applies fixes, fills gaps from other printings and the picture, and compares the picture with
 * the data, on the cards themselves. readings: from readPictures (optional).
 * Returns the cards to review: { number, name, image, type, notes: ['…'] }.
 */
export function checkDetails(cards, fixes, readings, numbers = new Map()) {
  const byNumber = new Map();
  for (const c of cards) {
    if (c.foilOf) continue; // the foil copy of an Action Point
    const k = shortNumber(c.number);
    byNumber.set(k, [...(byNumber.get(k) ?? []), c]);
  }
  const counts = { fixed: 0, filled: 0, fromPicture: 0, flagged: 0 };
  const review = [];
  for (const [number, group] of byNumber) {
    if (group.some(isActionPoint)) continue;
    const fix = fixes.get(number) ?? {};
    const notes = [];
    // A printing named differently from the others is probably filed under the wrong number
    // (Rukia Kuchiki (Release Event Winner) was under Dark Triad's BCV-1-032).
    const names = mostCommon(group.map((c) => baseName(c.name)));
    for (const c of group)
      if (baseName(c.name) !== names && !numbers.has(c.foilOf ?? c.id)) // a number line confirms it
        notes.push(`**number**: ${printing(c)} is named differently from the other printings of ${number}, so it may be filed under the wrong card number. Add \`${c.id} number <its number>\` with the number at the bottom left of the card: that moves it, or confirms it when it's ${number}`);
    const setAll = (key, value) => {
      for (const c of group) {
        if (value === null) delete c[key];
        else c[key] = value;
      }
    };

    // The type first: what a card should have depends on it.
    let type;
    if ('type' in fix) setAll('type', (type = fix.type));
    else {
      type = mostCommon(group.map((c) => c.type));
      const picture = pictureSays(group, readings, 'type');
      if (type && picture && picture !== type) notes.push(`**type**: the data says ${type}, the picture shows ${picture} (kept the data)`);
      if (!type && picture) {
        type = picture;
        counts.fromPicture++;
        notes.push(`**type**: none in the data; read **${picture}** from the picture`);
      } else if (!type) notes.push("**type**: none in the data, and the picture couldn't be read");
      if (type) setAll('type', type);
    }

    const keys = new Set([...(EXPECTED[type] ?? []), ...Object.keys(fix).filter((k) => k !== 'type')]);
    for (const key of keys) {
      const name = NAME_OF[key];
      if (key in fix) {
        setAll(key, fix[key]);
        counts.fixed++;
        continue;
      }
      if (key === 'trigger') continue; // checked below
      const value = mostCommon(group.map((c) => c[key]));
      const picture = key in READERS || key === 'generatedEnergy' ? pictureSays(group, readings, key) : undefined;
      // Printings of one card that say different things (Viper NIK-1-014: Y on most, YY on the U*).
      // TCGplayer writes blue energy as both U and B, which isn't a disagreement.
      const sameEnergy = (v) => (key === 'generatedEnergy' ? String(v).replace(/B/g, 'U') : v);
      const values = [...new Set(group.map((c) => c[key]).filter(has).map(sameEnergy))];
      if (values.length > 1)
        notes.push(`**${name}**: the printings disagree: ${group.filter((c) => has(c[key])).map((c) => `${printing(c)} says ${c[key]}`).join(', ')}; using ${value}`);

      if (value !== undefined) {
        for (const c of group) if (!has(c[key])) (c[key] = value), counts.filled++;
        const asShown = key === 'generatedEnergy' ? circles(value) : value;
        // + and - differ by one short stroke and few cards have -, so the readers can't tell them
        // apart: for the BP, only whether it has a sign is compared.
        const same = key === 'bp' ? (a, b) => bpNumber(a) + (bpSignOf(a) !== 'none') === bpNumber(b) + (bpSignOf(b) !== 'none') : (a, b) => a === b;
        // Each printing's picture on its own: an alt art can disagree when the others don't.
        const against = group.filter((c) => {
          const r = readings?.get(c.id)?.[key];
          return r?.sure && !same(r.label, asShown);
        });
        if (against.length) {
          const which = against.length === group.length ? 'every printing' : against.map(printing).join(', ');
          const says = [...new Set(against.map((c) => shown(key, readings.get(c.id)[key].label)))].join(' or ');
          notes.push(`**${name}**: the data says ${shown(key, asShown)}, the picture of ${which} shows ${says} (kept the data)`);
        }
        continue;
      }

      // Nothing in the data.
      if (key === 'generatedEnergy' && picture === '') {
        notes.push('**generated**: none in the data, and the picture shows no energy circles (left as none)');
        continue;
      }
      let filled;
      if (key === 'generatedEnergy' && picture) {
        // The circles' color: the card's activation color, else what the circle reader saw.
        const color = mostCommon(group.map((c) => c.activationEnergy?.split(';')[0])) ?? mostCommon(group.map((c) => (readings?.get(c.id)?.circle?.sure ? readings.get(c.id).circle.color : undefined)));
        if (LETTER[color]) filled = LETTER[color].repeat(picture.replace('+', '').length) + (picture.endsWith('+') ? '+' : '');
      } else if (picture !== undefined) filled = picture;
      if (filled !== undefined) {
        setAll(key, filled);
        counts.fromPicture++;
        notes.push(`**${name}**: none in the data; read **${filled}** from the picture`);
      } else if (key === 'energy') {
        setAll(key, '0');
        notes.push("**energy**: none in the data, and the picture couldn't be read; set to **0** (what a missing cost usually means)");
      } else notes.push(`**${name}**: none in the data, and the picture couldn't be read`);
    }

    // The trigger: the data's text against the picture's TRIGGER label and the tag above it.
    if (!('trigger' in fix) && type) {
      const text = mostCommon(group.map((c) => c.trigger));
      if (text) for (const c of group) if (!has(c.trigger)) (c.trigger = text), counts.filled++;
      const dataKind = text ? (triggerKind(text) ?? 'other') : 'none';
      const label = pictureSays(group, readings, 'trigger');
      const kind = pictureSays(group, readings, 'triggerKind');
      // The tag says which kind; the label alone only says whether there is one.
      const pictureKind = kind ?? (label === 'no' ? 'none' : undefined);
      const says = (k) => (k === 'none' ? 'no trigger' : k === 'other' ? 'a trigger' : `a ${k} trigger`);
      if (pictureKind !== undefined && pictureKind !== dataKind && dataKind !== 'other') notes.push(`**trigger**: the data says ${says(dataKind)}, the picture shows ${says(pictureKind)}${text ? ' (kept the data)' : ''}`);
      else if (label === 'yes' && !text && pictureKind === undefined) notes.push('**trigger**: the picture shows a TRIGGER label, but the data has no trigger text');
    }
    if (notes.length) review.push({ number, name: group[0].name, image: group[0].image, type, notes });
  }
  counts.flagged = review.length;
  review.sort((a, b) => a.number.localeCompare(b.number));
  return { review, counts };
}

const FIXES_URL = `https://github.com/${process.env.GITHUB_REPOSITORY ?? 'MichaelKomnick/arena-box-data'}/edit/main/fixes/details.txt`;

/** Markdown body for the GitHub issue. */
export function detailsMarkdown(review, problems) {
  const lines = [
    "The daily catalog build checks every card's details against its picture. These cards need a person: a detail the data leaves out (filled from the picture where it could be read), or the picture and the data disagreeing (the data is kept). The readings come from comparing pictures and are usually right, but not always.",
    '',
    `To settle a card, look at its picture and add a line to [fixes/details.txt](${FIXES_URL}) for each detail listed: the card number, the detail and its value, for example \`HTR-1-014 energy 0\`. A line with the value the data or the picture already has confirms it. If the card really has none, use \`none\`, like \`BLC-1-081 generated none\`. The card leaves this list on the next build, and this issue closes when the list is empty.`,
    '',
    'Details: `type` (Character, Event or Site), `energy` (cost, in the frame), `ap` (ACTION N), `bp` (like 3000, 3000+ or 3000-), `generated` (energy letters for the circles at the bottom right, with + for the ⊕, like PP or U+: P Purple, R Red, U Blue, G Green, Y Yellow), `activation` (its color, like Blue), `trigger` (its trigger text, or none).',
    '',
  ];
  if (problems.length) lines.push('**Lines in fixes/details.txt that could not be read:**', ...problems.map((p) => `- ${p}`), '');
  if (review.length) {
    lines.push(`**${review.length} cards:**`, '', '| Card | Name | Type | What to check | Picture |', '| --- | --- | --- | --- | --- |');
    for (const r of review) lines.push(`| ${r.number} | ${r.name.replace(/\|/g, '/')} | ${r.type ?? 'unknown'} | ${r.notes.join('<br>').replace(/\|/g, '/')} | ${r.image ? `[picture](${r.image.replace('_200w', '_in_1000x1000')})` : ''} |`);
  }
  return lines.join('\n') + '\n';
}
