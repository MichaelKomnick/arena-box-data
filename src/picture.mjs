/**
 * Card details read from the card picture: the card type (from the shape of the cost frame: a
 * hexagon on Characters, a diamond on Events, a square on Sites; the type label under the art
 * moves with the length of the effect text, so it isn't read), the energy cost (in the frame at the top left),
 * the AP cost ("ACTION 1" under it), the BP (bottom left), the generated energy (the colored
 * circles at the bottom right, with a ⊕ to the left when it's "+": each circle position is read on
 * its own), and the trigger (the red TRIGGER label at the bottom, and the tag of the effect above
 * it: Active, Color, Special, Final, Draw, Get or Raid). Every card puts these in the same places.
 *
 * Nothing here reads letters. Each region is shrunk to a small grayscale (or color) patch, and a
 * card's patch is compared with the same patch on cards whose details the data already gives:
 * the details of the closest-looking cards are the reading (see `readAll`). Alt arts with gold
 * or white numbers still match, because each patch is evened out for brightness first.
 *
 * `npm run check-pictures` tests every reader against the data; run it after changing anything.
 */
import jpeg from 'jpeg-js';

/** Energy circle positions, right to left: centers on a 600 px wide picture (measured on known cards). */
export const SLOTS = [554, 483, 412, 341];
const SLOT_Y = 791;

/**
 * Regions on a 600 px wide picture ([x, y, width, height]) and the patch size each is shrunk to.
 * mode: gray (1 value per pixel), rgb (3), or vs (2: brightness and color strength, for telling a
 * colored circle from the gray ⊕).
 */
export const REGIONS = {
  energy: { box: [40, 42, 58, 54], size: [20, 19], mode: 'gray' },
  // Close up on the cost number alone (the frame around it says the type, but blurs 8 with 3).
  costDigits: { box: [46, 46, 44, 46], size: [18, 19], mode: 'gray' },
  ap: { box: [90, 96, 22, 30], size: [8, 11], mode: 'gray' },
  bp: { box: [38, 758, 200, 42], size: [80, 16], mode: 'gray' },
  // Close up on the BP's first two digits (3500 and 2500 look alike in the whole BP).
  bpLead: { box: [40, 760, 70, 40], size: [24, 14], mode: 'gray' },
  // Close up on where the BP's +, - or ± sits (after four digits, or five).
  bpSign: { box: [150, 760, 100, 40], size: [34, 14], mode: 'gray' },
  trigger: { box: [230, 744, 150, 28], size: [15, 4], mode: 'rgb' },
  // The trigger effect's tag (Active, Draw, Get…), just above the TRIGGER label. It sits higher
  // when the effect takes two lines, so the region covers both places.
  triggerKind: { box: [48, 692, 84, 62], size: [21, 16], mode: 'gray' },
  ...Object.fromEntries(SLOTS.map((x, i) => [`slot${i}`, { box: [x - 30, SLOT_Y - 30, 60, 60], size: [10, 10], mode: 'vs' }])),
  // The middle of the rightmost circle, for its color.
  circle: { box: [544, 781, 20, 20], size: [4, 4], mode: 'rgb' },
};
const CHANNELS = { gray: 1, rgb: 3, vs: 2 };

/** One region of a decoded picture, averaged down to its patch size. */
function patch(img, { box: [x0, y0, w, h], size: [pw, ph], mode }) {
  const k = img.width / 600;
  const ch = CHANNELS[mode];
  const out = new Uint8Array(pw * ph * ch);
  for (let py = 0; py < ph; py++)
    for (let px = 0; px < pw; px++) {
      const sum = [0, 0, 0];
      let n = 0;
      const xa = Math.floor((x0 + (px * w) / pw) * k), xb = Math.floor((x0 + ((px + 1) * w) / pw) * k);
      const ya = Math.floor((y0 + (py * h) / ph) * k), yb = Math.floor((y0 + ((py + 1) * h) / ph) * k);
      for (let y = ya; y < Math.max(yb, ya + 1) && y < img.height; y++)
        for (let x = xa; x < Math.max(xb, xa + 1) && x < img.width; x++) {
          const i = (y * img.width + x) * 4;
          sum[0] += img.data[i];
          sum[1] += img.data[i + 1];
          sum[2] += img.data[i + 2];
          n++;
        }
      const [r, g, b] = sum.map((v) => v / Math.max(n, 1));
      const o = (py * pw + px) * ch;
      if (mode === 'rgb') (out[o] = r), (out[o + 1] = g), (out[o + 2] = b);
      else if (mode === 'gray') out[o] = 0.299 * r + 0.587 * g + 0.114 * b;
      else {
        const max = Math.max(r, g, b);
        out[o] = max;
        out[o + 1] = max ? ((max - Math.min(r, g, b)) / max) * 255 : 0;
      }
    }
  return out;
}

/** Bytes per picture in the cache (each value kept to 4 bits, two to a byte). */
const VALUES = Object.values(REGIONS).reduce((a, r) => a + r.size[0] * r.size[1] * CHANNELS[r.mode], 0);
export const PACKED_BYTES = Math.ceil(VALUES / 2);

/** Every region's patch for one JPEG picture, packed for the cache (4 bits a value, base64url, regions in REGIONS order). */
export function picturePatches(bytes) {
  const img = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
  const values = Object.values(REGIONS).flatMap((r) => [...patch(img, r)]);
  const packed = new Uint8Array(PACKED_BYTES);
  values.forEach((v, i) => (packed[i >> 1] |= (v >> 4) << (i & 1 ? 0 : 4)));
  return Buffer.from(packed).toString('base64url');
}

/** The patches of one cached picture, by region name (values back on a 0-255 scale). */
export function unpackPatches(packed) {
  const bytes = new Uint8Array(Buffer.from(packed, 'base64url'));
  const out = {};
  let i = 0;
  for (const [name, r] of Object.entries(REGIONS)) {
    const len = r.size[0] * r.size[1] * CHANNELS[r.mode];
    const p = new Uint8Array(len);
    for (let j = 0; j < len; j++, i++) p[j] = ((bytes[i >> 1] >> (i & 1 ? 0 : 4)) & 15) * 17;
    out[name] = p;
  }
  return out;
}

/** A patch evened out for brightness and contrast (mean 0, spread 1), so gold and white numbers compare alike. */
export function normalized(p) {
  const v = Float32Array.from(p);
  let mean = 0;
  for (const x of v) mean += x;
  mean /= v.length;
  let sd = 0;
  for (const x of v) sd += (x - mean) ** 2;
  sd = Math.sqrt(sd / v.length) || 1;
  for (let i = 0; i < v.length; i++) v[i] = (v[i] - mean) / sd;
  return v;
}

/** Hue (0-359) and saturation (0-1) of an RGB triple. */
export function hueSat(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (!d) return { hue: 0, sat: 0, max };
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { hue: (h * 60 + 360) % 360, sat: d / max, max };
}

/**
 * Reads one detail for many cards at once by comparing patches (k nearest neighbors).
 * known: [{ group, label, vec }], the cards whose data gives the detail. group is the card number:
 * a card is never compared with a printing of its own number (they're the same picture or
 * nearly), so a reading is a fair test even for cards the data already has.
 * Returns for each query { label, sure, votes, distance }: sure when all k neighbors agree and
 * the nearest is close enough (maxDistance, per value; tune with check-pictures).
 * perLabel: compare with at most this many known cards per value (an even spread), for speed.
 */
export function nearest(known, queries, { k = 3, maxDistance = Infinity, perLabel = Infinity } = {}) {
  if (perLabel < Infinity) {
    const by = new Map();
    for (const c of known) by.set(c.label, [...(by.get(c.label) ?? []), c]);
    known = [...by.values()].flatMap((list) => (list.length <= perLabel ? list : list.filter((_, i) => i % Math.ceil(list.length / perLabel) === 0)));
  }
  return queries.map((q) => {
    const best = [];
    for (const c of known) {
      if (c.group === q.group) continue;
      let d = 0;
      const a = c.vec, b = q.vec;
      for (let i = 0; i < a.length; i++) {
        const t = a[i] - b[i];
        d += t * t;
        if (best.length === k && d >= best[k - 1].d) break;
      }
      if (best.length < k || d < best[best.length - 1].d) {
        best.push({ d, label: c.label });
        best.sort((x, y) => x.d - y.d);
        if (best.length > k) best.pop();
      }
    }
    const votes = new Map();
    for (const b of best) votes.set(b.label, (votes.get(b.label) ?? 0) + 1);
    const [label, n] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [undefined, 0];
    const distance = best[0] ? Math.sqrt(best[0].d / q.vec.length) : Infinity;
    return { label, sure: n === best.length && best.length === k && distance <= maxDistance, votes: n, distance };
  });
}

/** The color of the rightmost energy circle, from its middle: { color, sure }. A second witness next to the frame. */
export function circleColor(circlePatch, hueColor) {
  const votes = new Map();
  let n = 0;
  for (let i = 0; i < circlePatch.length; i += 3) {
    const { hue, sat, max } = hueSat(circlePatch[i], circlePatch[i + 1], circlePatch[i + 2]);
    if (sat < 0.4 || max < 60) continue;
    const c = hueColor(hue);
    votes.set(c, (votes.get(c) ?? 0) + 1);
    n++;
  }
  const [color, v] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  return { color, sure: n >= 12 && v / n >= 0.8 };
}

/**
 * Patches for the given pictures, cached by image URL so each picture is downloaded once (the
 * 600 px version). `fromDir` (optional) reads pictures from a local folder first, named
 * "<card id>.jpg" (see check-pictures).
 */
export async function loadPatches(cards, cache, { userAgent, pauseMs = 120, fromDir } = {}) {
  const { readFile } = await import('node:fs/promises');
  const size = Math.ceil((PACKED_BYTES * 4) / 3); // base64url length: older layouts are fetched again
  let fetched = 0, failed = 0;
  for (const c of cards) {
    if (!c.image || cache[c.image]?.length === size) continue;
    try {
      let bytes;
      if (fromDir) bytes = await readFile(`${fromDir}/${c.id}.jpg`).catch(() => null);
      if (!bytes) {
        await new Promise((r) => setTimeout(r, pauseMs));
        const res = await fetch(c.image.replace('_200w', '_in_1000x1000'), { headers: { 'User-Agent': userAgent } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        bytes = new Uint8Array(await res.arrayBuffer());
      }
      cache[c.image] = picturePatches(bytes);
      fetched++;
    } catch {
      failed++;
    }
  }
  return { fetched, failed };
}
