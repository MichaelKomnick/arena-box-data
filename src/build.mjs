/**
 * Builds the ArenaBox card catalog from tcgcsv.com (TCGplayer data, refreshed daily
 * around 20:00 UTC) and writes static JSON to public/v1/ for Cloudflare Pages.
 *
 *   node src/build.mjs          skip if tcgcsv hasn't updated since the last build
 *   node src/build.mjs --force  rebuild anyway
 *   node src/build.mjs --fixes-only   redo only card details and colors on the files already built
 *                                     (after fixes/ changes; doesn't contact tcgcsv). --colors-only
 *                                     is the old name and still works.
 *
 * tcgcsv's rules (https://tcgcsv.com/docs): check last-updated.txt first, sync at
 * most once a day, send a custom User-Agent, and pause between requests.
 * No dependencies: Node 20's built-in fetch and crypto.
 */
import { createHash } from 'node:crypto';
import { fingerprintJpeg } from './art.mjs';
import { loadHistograms } from './color.mjs';
import { assignColors, isActionPoint, readFixes, reviewMarkdown } from './colors.mjs';
import { checkDetails, detailsMarkdown, fixNumbers, readDetailFixes, readPictures } from './details.mjs';
import { loadPatches } from './picture.mjs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'v1');
const BASE = 'https://tcgcsv.com';
const CATEGORY = 81; // Union Arena on TCGplayer
const USER_AGENT = 'ArenaBoxData/0.1';
const PAUSE_MS = 250;
/** Fingerprints of card art, kept between runs so each image is fetched once (committed, not published). */
const ART_CACHE = join(ROOT, 'cache', 'art.json');
/** Cost-frame color samples, kept between runs like the art cache (committed, not published). */
const COLOR_CACHE = join(ROOT, 'cache', 'color.json');
/** Color fixes kept by a person (see src/colors.mjs). */
const COLOR_FIXES = join(ROOT, 'fixes', 'colors.txt');
/** Cards that need a person to check their color; the workflow turns this into a GitHub issue. */
const COLOR_REVIEW = join(ROOT, 'cache', 'color-review.md');
/** Card detail fixes kept by a person, and the cards that need one (see src/details.mjs). */
const DETAIL_FIXES = join(ROOT, 'fixes', 'details.txt');
const DETAILS_REVIEW = join(ROOT, 'cache', 'details-review.md');
/** Patches of each card picture for reading its details (src/picture.mjs), kept between runs like the art cache. */
const PICTURE_CACHE = join(ROOT, 'cache', 'picture.json');
/**
 * TCGplayer's own value of every detail a fix, another printing or the picture changed, by card id
 * (null: there was none). A fixes-only rebuild starts again from these, so a card filled from its
 * picture stays on the issue's list, and deleting a fix line takes effect at once.
 */
const DETAILS_SOURCE = join(ROOT, 'cache', 'details-source.json');
const DETAIL_KEYS = ['type', 'energy', 'ap', 'bp', 'generatedEnergy', 'activationEnergy', 'trigger'];
/** Pause between card image downloads from TCGplayer's CDN. */
const IMAGE_PAUSE_MS = 120;
const FORMAT = 1;

/** Card details kept from TCGplayer's extendedData (name in TCGplayer -> key in our files). */
const ATTRS = {
  SeriesName: 'series',
  CardType: 'type',
  RequiredEnergy: 'energy',
  ActionPointCost: 'ap',
  BattlePointBP: 'bp',
  GeneratedEnergy: 'generatedEnergy',
  ActivationEnergy: 'activationEnergy',
  Trigger: 'trigger',
  Affinities: 'affinities',
  Description: 'text',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);
let requests = 0;

/** GET with the required User-Agent, a pause before each call, and retries for throttling/server errors. */
async function get(path, { json = true } = {}) {
  for (let attempt = 1; ; attempt++) {
    await sleep(PAUSE_MS);
    requests++;
    const res = await fetch(`${BASE}${path}`, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
    if (res.ok) return json ? res.json() : res.text();
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= 4) throw new Error(`GET ${path} failed: HTTP ${res.status}`);
    const wait = res.status === 429 ? 60_000 * attempt : 5_000 * attempt;
    console.warn(`GET ${path}: HTTP ${res.status}, retrying in ${wait / 1000}s`);
    await sleep(wait);
  }
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

/** Stable JSON so unchanged data produces identical files (and hashes) day to day. */
const stringify = (v) => JSON.stringify(v);

async function main() {
  if (process.argv.includes('--fixes-only') || process.argv.includes('--colors-only')) return refix();
  const force = process.argv.includes('--force');
  const sourceUpdatedAt = (await get('/last-updated.txt', { json: false })).trim();
  const previous = await readJson(join(OUT, 'manifest.json'));
  if (!force && previous?.sourceUpdatedAt === sourceUpdatedAt) {
    console.log(`tcgcsv not updated since ${sourceUpdatedAt}; nothing to do.`);
    return;
  }

  const groups = (await get(`/tcgplayer/${CATEGORY}/groups`)).results;
  const sets = [];
  const prices = {};
  let cardTotal = 0;

  await rm(join(OUT, 'sets'), { recursive: true, force: true });
  await mkdir(join(OUT, 'sets'), { recursive: true });

  const collected = [];
  for (const g of groups) {
    const products = (await get(`/tcgplayer/${CATEGORY}/${g.groupId}/products`)).results ?? [];
    const priceRows = (await get(`/tcgplayer/${CATEGORY}/${g.groupId}/prices`)).results ?? [];

    // Prices per product, by printing: TCGplayer's subTypeName ("Normal" / "Foil").
    const byProduct = new Map();
    for (const p of priceRows) {
      if (p.marketPrice == null && p.midPrice == null) continue;
      const entry = byProduct.get(p.productId) ?? {};
      const key = p.subTypeName === 'Foil' ? 'foil' : 'normal';
      entry[key] = round(p.marketPrice ?? p.midPrice);
      byProduct.set(p.productId, entry);
    }

    const cards = [];
    for (const p of products) {
      const ext = Object.fromEntries((p.extendedData ?? []).map((e) => [e.name, e.value]));
      if (!ext.Number) continue; // sealed product (boxes, packs), not a card
      const card = {
        id: String(p.productId),
        name: p.name,
        number: String(ext.Number).trim(),
        rarity: ext.Rarity ?? null,
        image: p.imageUrl ?? null,
        url: p.url ?? null,
      };
      for (const [from, to] of Object.entries(ATTRS)) {
        if (ext[from] != null && ext[from] !== '') card[to] = cleanText(ext[from]);
      }
      cards.push(card);
      const pr = byProduct.get(p.productId);
      if (pr) prices[card.id] = pr;
      // TCGplayer prices some cards both Normal and Foil.
      // - Action Points really come in both: the card keeps its Normal price, and a second
      //   printing "<name> (Foil)" gets the Foil price, like foil box toppers (which TCGplayer lists
      //   as products of their own). The app shows and counts each copy at its own printing's price.
      // - Anything else (the starter decks' SRs, two promos) is the same card either way (every SR
      //   is foil): keep the Normal price only, where most of it is listed.
      if (pr?.normal != null && pr?.foil != null) {
        prices[card.id] = { normal: pr.normal };
        if (isActionPoint(card)) {
          const foil = { ...card, id: `${card.id}-foil`, name: `${card.name} (Foil)`, foilOf: card.id };
          cards.push(foil);
          prices[foil.id] = { foil: pr.foil };
        }
      }
    }
    if (!cards.length) continue;
    collected.push({ g, cards });
  }

  const all = collected.flatMap((x) => x.cards);
  await fixCardNumbers(all);
  const readings = await readCardPictures(all);
  await fixDetails(all, readings);
  await addArtFingerprints(all);
  await addColors(all, readings);

  for (const { g, cards } of collected) {
    cards.sort((a, b) => a.number.localeCompare(b.number) || a.name.localeCompare(b.name));
    const file = `sets/${g.groupId}.json`;
    const body = stringify({
      id: String(g.groupId),
      name: g.name,
      abbreviation: g.abbreviation ?? null,
      releaseDate: g.publishedOn ?? null,
      cards,
    });
    await writeFile(join(OUT, file), body);
    sets.push({
      id: String(g.groupId),
      name: g.name,
      abbreviation: g.abbreviation ?? null,
      releaseDate: g.publishedOn ?? null,
      cardCount: cards.length,
      file,
      hash: hash(body),
    });
    cardTotal += cards.length;
    console.log(`${g.abbreviation ?? g.groupId}: ${cards.length} cards`);
  }

  sets.sort((a, b) => (b.releaseDate ?? '').localeCompare(a.releaseDate ?? ''));
  const pricesBody = stringify({ sourceUpdatedAt, currency: 'USD', prices });
  await writeFile(join(OUT, 'prices.json'), pricesBody);

  const manifest = {
    format: FORMAT,
    game: 'union-arena',
    source: 'tcgcsv.com (TCGplayer data)',
    sourceUpdatedAt,
    generatedAt: new Date().toISOString(),
    cardCount: cardTotal,
    sets,
    prices: { file: 'prices.json', hash: hash(pricesBody), count: Object.keys(prices).length },
  };
  await writeFile(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Done: ${sets.length} sets, ${cardTotal} cards, ${manifest.prices.count} prices, ${requests} requests.`);
}

/**
 * Alt arts (SR vs SR* vs SR**…) share a card number and text, so the app tells them apart by
 * their artwork. Fingerprint every card whose number also exists with a different number of
 * rarity stars; other cards don't need one. Images are fetched once and cached by URL.
 */
async function addArtFingerprints(cards) {
  const stars = (c) => (c.rarity ?? '').split('*').length - 1;
  const byShort = new Map();
  for (const c of cards) {
    const k = c.number.split('/').pop();
    byShort.set(k, [...(byShort.get(k) ?? []), c]);
  }
  const cache = (await readJson(ART_CACHE)) ?? {};
  let fetched = 0, failed = 0, used = 0;
  for (const group of byShort.values()) {
    if (new Set(group.map(stars)).size < 2) continue;
    for (const c of group) {
      if (!c.image) continue;
      let fp = cache[c.image];
      if (!fp) {
        try {
          await sleep(IMAGE_PAUSE_MS);
          const res = await fetch(c.image, { headers: { 'User-Agent': USER_AGENT } });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          fp = fingerprintJpeg(new Uint8Array(await res.arrayBuffer()));
          cache[c.image] = fp;
          fetched++;
        } catch (e) {
          failed++;
          continue; // no fingerprint: the app falls back to asking
        }
      }
      c.art = fp;
      used++;
    }
  }
  const sorted = Object.fromEntries(Object.entries(cache).sort(([a], [b]) => a.localeCompare(b)));
  await mkdir(dirname(ART_CACHE), { recursive: true });
  await writeFile(ART_CACHE, JSON.stringify(sorted, null, 1) + '\n');
  console.log(`Art fingerprints: ${used} cards (${fetched} new images, ${failed} failed).`);
}

/**
 * Re-apply detail fixes and colors to the set files already in public/v1 and update their hashes
 * in the manifest. A fix line that was deleted takes effect at the next full build, which starts
 * again from TCGplayer's data.
 */
async function refix() {
  const manifest = await readJson(join(OUT, 'manifest.json'));
  if (!manifest) throw new Error('No catalog built yet; run a full build first.');
  const files = await Promise.all(manifest.sets.map(async (s) => ({ entry: s, data: await readJson(join(OUT, s.file)) })));
  for (const f of files) for (const c of f.data.cards) delete c.color;
  const all = files.flatMap((f) => f.data.cards);
  await fixCardNumbers(all);
  const readings = await readCardPictures(all);
  await fixDetails(all, readings, { fromSource: true });
  await addColors(all, readings);
  for (const f of files) {
    const body = stringify(f.data);
    await writeFile(join(OUT, f.entry.file), body);
    f.entry.hash = hash(body);
  }
  manifest.generatedAt = new Date().toISOString();
  await writeFile(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Re-applied fixes to ${files.length} sets.`);
}

/**
 * Printings TCGplayer filed under another card's number get their own (fixes/details.txt "number"
 * lines), before anything groups printings by number.
 */
async function fixCardNumbers(cards) {
  const moved = fixNumbers(cards, (await readDetailFixes(DETAIL_FIXES)).numbers);
  if (moved) console.log(`Card numbers: ${moved} printings moved to their real number.`);
}

/**
 * Every card's details read from its picture (see src/picture.mjs). Each picture is downloaded
 * once and kept as small patches, so a daily run only downloads new cards' pictures.
 */
async function readCardPictures(cards) {
  const cache = (await readJson(PICTURE_CACHE)) ?? {};
  const todo = cards.filter((c) => !c.foilOf && !isActionPoint(c));
  const { fetched, failed } = await loadPatches(todo, cache, { userAgent: USER_AGENT, pauseMs: IMAGE_PAUSE_MS });
  // One picture per line, so a day's new cards are a small change in git.
  const lines = Object.entries(cache).sort(([a], [b]) => a.localeCompare(b)).map(([url, p]) => `${JSON.stringify(url)}:${JSON.stringify(p)}`);
  await writeFile(PICTURE_CACHE, `{\n${lines.join(',\n')}\n}\n`);
  const t = Date.now();
  const readings = readPictures(cards, cache, (await readDetailFixes(DETAIL_FIXES)).fixes);
  console.log(`Pictures: ${readings.size} read in ${((Date.now() - t) / 1000).toFixed(0)}s (${fetched} new, ${failed} failed).`);
  return readings;
}

/**
 * Card details: fixes from fixes/details.txt, gaps filled from other printings and the pictures
 * (see src/details.mjs). fromSource: the cards are already published ones (a fixes-only
 * rebuild), so TCGplayer's values are put back first.
 */
async function fixDetails(cards, readings, { fromSource = false } = {}) {
  const source = fromSource ? ((await readJson(DETAILS_SOURCE)) ?? {}) : {};
  for (const c of cards)
    for (const [key, value] of Object.entries(source[c.id] ?? {})) {
      if (value === null) delete c[key];
      else c[key] = value;
    }
  const before = new Map(cards.map((c) => [c.id, Object.fromEntries(DETAIL_KEYS.map((k) => [k, c[k] ?? null]))]));
  const { fixes, numbers, problems } = await readDetailFixes(DETAIL_FIXES);
  const { review, counts } = checkDetails(cards, fixes, readings, numbers);
  const changed = {};
  for (const c of cards) {
    const was = before.get(c.id);
    const diff = Object.fromEntries(DETAIL_KEYS.filter((k) => (c[k] ?? null) !== was[k]).map((k) => [k, was[k]]));
    if (Object.keys(diff).length) changed[c.id] = diff;
  }
  await writeFile(DETAILS_SOURCE, JSON.stringify(changed, null, 1) + '\n');
  await writeFile(DETAILS_REVIEW, review.length || problems.length ? detailsMarkdown(review, problems) : '');
  console.log(`Details: ${counts.fixed} from fixes, ${counts.filled} filled from other printings, ${counts.fromPicture} from pictures; ${review.length} cards to review.`);
}

/**
 * Every card gets a `color` (see src/colors.mjs). The cost frame on each picture is sampled
 * once and cached, so a daily run only downloads pictures of new cards.
 */
async function addColors(cards, readings) {
  const cache = (await readJson(COLOR_CACHE)) ?? {};
  const urls = new Set(cards.filter((c) => c.image && !isActionPoint(c)).map((c) => c.image));
  const { fetched, failed } = await loadHistograms(urls, cache, { userAgent: USER_AGENT, pauseMs: IMAGE_PAUSE_MS });
  await writeFile(COLOR_CACHE, JSON.stringify(Object.fromEntries(Object.entries(cache).sort(([a], [b]) => a.localeCompare(b))), null, 1) + '\n');
  const { fixes, problems } = await readFixes(COLOR_FIXES);
  const { review, counts } = assignColors(cards, cache, fixes, readings);
  await writeFile(COLOR_REVIEW, review.length || problems.length ? reviewMarkdown(review, problems) : '');
  console.log(
    `Colors: ${counts.data} from data, ${counts.picture} from pictures, ${counts.fix} from fixes, ${counts.none} unknown; ` +
      `${review.length} to review (${fetched} new pictures, ${failed} failed).`,
  );
}

const round = (n) => Math.round(n * 100) / 100;
/** TCGplayer card text contains HTML line breaks and tags. */
const cleanText = (v) =>
  String(v)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
