/**
 * Card color from the card picture, for cards whose TCGplayer data has no color.
 *
 * Every card has its energy cost in a frame at the top left, filled with the card's color: a
 * hexagon on Characters, a diamond on Events, a square on Sites. The sample is a small diamond in
 * the middle, which fits inside all three.
 * Alt arts drop the colored border but keep the frame, so the frame is what we sample:
 * the hue of its colored pixels (the number and outline are skipped).
 *
 * The cost number inside the frame is black. When the middle of the frame has no dark
 * pixels, the frame isn't really there (art covers it, as on Ken Kaneki TKG-1-102, or a gold
 * promo frame), so the reading is never treated as sure.
 *
 * The hue ranges were checked against every card whose color the data already gives; run
 * `npm run check-colors` after changing anything here.
 */
import jpeg from 'jpeg-js';

export const COLORS = ['Red', 'Yellow', 'Green', 'Blue', 'Purple'];

/** Frame center and half-size on a 200 px wide picture (scaled for other sizes). */
const CX = 22;
const CY = 23;
const HALF = 9;
/** Hue histogram: 36 bins of 10 degrees. */
const BINS = 36;

/** Half-size of the frame's middle, where the black cost number is. */
const NUMBER_HALF = 5;

/**
 * Hue (0-359) of colored pixels inside the cost frame as a 36-bin histogram, followed by two
 * more values: dark pixels in the frame's middle, and all pixels there (for the number check).
 */
export function frameHistogram(data, width) {
  const k = width / 200;
  const hist = new Array(BINS + 2).fill(0);
  const cx = CX * k, cy = CY * k, half = HALF * k;
  for (let y = Math.floor(cy - half); y <= Math.ceil(cy + half); y++) {
    for (let x = Math.floor(cx - half); x <= Math.ceil(cx + half); x++) {
      const dist = Math.abs(x - cx) + Math.abs(y - cy);
      if (dist > half) continue; // outside the sampled diamond
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      if (dist <= NUMBER_HALF * k) {
        hist[BINS + 1]++;
        if (max < 80) hist[BINS]++; // part of the black number
      }
      if (max < 70 || (max - min) / max < 0.35) continue; // dark outline or white number
      let h;
      const d = max - min;
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h = (h * 60 + 360) % 360;
      hist[Math.floor(h / (360 / BINS))]++;
    }
  }
  return hist;
}

/** Which color each 10-degree hue bin counts toward. */
const BIN_COLOR = Array.from({ length: BINS }, (_, i) => hueColor(i * 10 + 5));
export function hueColor(h) {
  if (h < 25 || h >= 330) return 'Red';
  if (h < 75) return 'Yellow';
  if (h < 170) return 'Green';
  if (h < 255) return 'Blue';
  return 'Purple';
}

/**
 * The frame's color and how sure we are: share = the winning color's fraction of the colored
 * pixels; pixels = how many colored pixels there were. Unsure results go to a person to check.
 */
export function classify(hist) {
  const votes = Object.fromEntries(COLORS.map((c) => [c, 0]));
  let total = 0;
  for (let i = 0; i < BINS; i++) {
    votes[BIN_COLOR[i]] += hist[i];
    total += hist[i];
  }
  const [color, n] = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
  const share = total ? n / total : 0;
  const numberShown = hist[BINS + 1] ? hist[BINS] / hist[BINS + 1] >= MIN_NUMBER : true;
  return { color: total ? color : null, share, pixels: total, numberShown, sure: numberShown && total >= MIN_PIXELS && share >= MIN_SHARE };
}
/** Thresholds for trusting the picture (tuned with `npm run check-colors`). */
export const MIN_PIXELS = 40;
export const MIN_SHARE = 0.75;
/** Share of the frame's middle that must be dark (the black number) for the frame to count. */
export const MIN_NUMBER = 0.05;

/** Histogram for a JPEG picture. */
export function histogramJpeg(bytes) {
  const img = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
  return frameHistogram(img.data, img.width);
}

/** Compact cache form: counts as base-36 numbers joined by "." */
export const packHist = (h) => h.map((n) => n.toString(36)).join('.');
export const unpackHist = (s) => s.split('.').map((n) => parseInt(n, 36));

/**
 * Frame histograms for the given pictures, cached by image URL so each picture is downloaded
 * once. `fromDir` (optional) reads pictures from a local folder first (named like the URL's file).
 */
export async function loadHistograms(urls, cache, { userAgent, pauseMs = 120, fromDir } = {}) {
  const { readFile } = await import('node:fs/promises');
  let fetched = 0, failed = 0;
  for (const url of urls) {
    if (cache[url] && cache[url].split('.').length === BINS + 2) continue; // older entries lack the number check
    try {
      let bytes;
      if (fromDir) bytes = await readFile(`${fromDir}/${url.split('/').pop()}`).catch(() => null);
      if (!bytes) {
        await new Promise((r) => setTimeout(r, pauseMs));
        const res = await fetch(url, { headers: { 'User-Agent': userAgent } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        bytes = new Uint8Array(await res.arrayBuffer());
      }
      cache[url] = packHist(histogramJpeg(bytes));
      fetched++;
    } catch {
      failed++;
    }
  }
  return { fetched, failed };
}
