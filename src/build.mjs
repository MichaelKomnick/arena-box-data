/**
 * Builds the ArenaBox card catalog from tcgcsv.com (TCGplayer data, refreshed daily
 * around 20:00 UTC) and writes static JSON to public/v1/ for Cloudflare Pages.
 *
 *   node src/build.mjs          skip if tcgcsv hasn't updated since the last build
 *   node src/build.mjs --force  rebuild anyway
 *
 * tcgcsv's rules (https://tcgcsv.com/docs): check last-updated.txt first, sync at
 * most once a day, send a custom User-Agent, and pause between requests.
 * No dependencies: Node 20's built-in fetch and crypto.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'v1');
const BASE = 'https://tcgcsv.com';
const CATEGORY = 81; // Union Arena on TCGplayer
const USER_AGENT = 'ArenaBoxData/0.1';
const PAUSE_MS = 250;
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
    }
    if (!cards.length) continue;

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
