/**
 * Card art fingerprints, used by the app to tell alt arts apart (SR vs SR* vs SR**…),
 * which share a number and text but have completely different artwork.
 *
 * A fingerprint is the card's average color in a 6 x 8 grid (a fixed recipe, not a
 * trained model), 4 bits per color channel: 72 bytes, sent as 96 base64url characters.
 * The app computes the same grid from the photo inside the scanner's card outline and
 * compares them with a lighting-tolerant distance (see compare below).
 *
 * KEEP IN SYNC with arena-box: src/scan/art.ts (same grid, margins and encoding).
 */
import jpeg from 'jpeg-js';

export const GRID_X = 6;
export const GRID_Y = 8;
/** Ignore this fraction of each edge: card borders and a slightly misaligned outline. */
export const MARGIN = 0.06;

/** Average RGB per grid cell, from RGBA pixels. */
export function gridColors(data, width, height) {
  const x0 = Math.floor(width * MARGIN);
  const y0 = Math.floor(height * MARGIN);
  const w = width - 2 * x0;
  const h = height - 2 * y0;
  const out = new Array(GRID_X * GRID_Y * 3).fill(0);
  for (let gy = 0; gy < GRID_Y; gy++) {
    for (let gx = 0; gx < GRID_X; gx++) {
      const xa = x0 + Math.floor((gx * w) / GRID_X);
      const xb = x0 + Math.floor(((gx + 1) * w) / GRID_X);
      const ya = y0 + Math.floor((gy * h) / GRID_Y);
      const yb = y0 + Math.floor(((gy + 1) * h) / GRID_Y);
      let r = 0, g = 0, b = 0, n = 0;
      for (let y = ya; y < yb; y++) {
        for (let x = xa; x < xb; x++) {
          const i = (y * width + x) * 4;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          n++;
        }
      }
      const k = (gy * GRID_X + gx) * 3;
      out[k] = r / n;
      out[k + 1] = g / n;
      out[k + 2] = b / n;
    }
  }
  return out;
}

/** 0-255 values -> 4-bit pairs -> base64url. */
export function encode(colors) {
  const bytes = new Uint8Array(colors.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    const hi = Math.min(15, Math.round(colors[2 * i] / 17));
    const lo = Math.min(15, Math.round(colors[2 * i + 1] / 17));
    bytes[i] = (hi << 4) | lo;
  }
  return Buffer.from(bytes).toString('base64url');
}

export function decode(fp) {
  const bytes = Buffer.from(fp, 'base64url');
  const out = [];
  for (const b of bytes) out.push((b >> 4) * 17, (b & 15) * 17);
  return out;
}

/** Per-channel z-scores, so overall brightness and contrast (lighting) don't matter. */
function normalize(colors) {
  const out = new Array(colors.length);
  for (let ch = 0; ch < 3; ch++) {
    let sum = 0, sq = 0, n = 0;
    for (let i = ch; i < colors.length; i += 3) { sum += colors[i]; sq += colors[i] * colors[i]; n++; }
    const mean = sum / n;
    const sd = Math.sqrt(Math.max(sq / n - mean * mean, 1));
    for (let i = ch; i < colors.length; i += 3) out[i] = (colors[i] - mean) / sd;
  }
  return out;
}

/** 0 = same art; about 2 = unrelated; up to 4. */
export function compare(a, b) {
  const x = normalize(a);
  const y = normalize(b);
  let d = 0;
  for (let i = 0; i < x.length; i++) d += (x[i] - y[i]) ** 2;
  return d / x.length;
}

/** Fingerprint a JPEG (Buffer/Uint8Array). */
export function fingerprintJpeg(bytes) {
  const img = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
  return encode(gridColors(img.data, img.width, img.height));
}
