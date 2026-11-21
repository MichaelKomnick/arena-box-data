# arena-box-data

The Union Arena card catalog behind the [ArenaBox](https://github.com/MichaelKomnick/arena-box) app.

A GitHub Actions job runs daily at 20:30 UTC, shortly after [tcgcsv.com](https://tcgcsv.com) refreshes its copy of TCGplayer's data (~20:00 UTC). It builds static JSON files, commits them (which keeps a day-by-day price history in git), and deploys them to Cloudflare Pages. The app downloads only the files that changed, so no user needs an API key.

Thanks to [TCGCSV](https://tcgcsv.com) for making this data available.

## Files (format 1)

All under `/v1/`:

| File | Contents |
| --- | --- |
| `manifest.json` | `sourceUpdatedAt`, total `cardCount`, every set (`id`, `name`, `abbreviation`, `releaseDate`, `cardCount`, `file`, `hash`), and the prices file's `hash`. Small; check it first. |
| `sets/{id}.json` | One set: `{ id, name, abbreviation, releaseDate, cards: [...] }`. |
| `prices.json` | `{ sourceUpdatedAt, currency: "USD", prices: { [cardId]: { normal?, foil? } } }`: TCGplayer market price per printing. |

A card:

```json
{
  "id": "715632",
  "name": "Rem (048) (Box Topper Foil)",
  "number": "UE24BT/REZ-1-048",
  "rarity": "C",
  "image": "https://tcgplayer-cdn.tcgplayer.com/product/715632_200w.jpg",
  "url": "https://www.tcgplayer.com/product/715632/...",
  "series": "Re:ZERO -Starting Life in Another World-",
  "type": "Character",
  "energy": "0", "ap": "1", "bp": "1500",
  "trigger": "...", "text": "..."
}
```

- `id` is TCGplayer's product ID. Special versions (box toppers, parallels like `R*`, release-event cards) are separate cards with the same `number`.
- Sealed products (boxes, packs) are left out.
- `art` (only on cards whose number also exists with a different number of rarity stars, i.e. alt arts): a fingerprint of the card's artwork, the average color in a 6 × 8 grid at 4 bits per channel, base64url. The app compares it with the photo to tell SR / SR★ / SR★★ apart, since they share number and text. It's a fixed recipe, not a trained model; see `src/art.mjs`. Fingerprints are cached in `cache/art.json` (by image URL), so each image is downloaded once.
- Images stay on TCGplayer's CDN; swap `_200w` for `_in_1000x1000` for a larger image.
- A set's `hash` changes only when its cards change, so clients re-download a set only then. `prices.json` changes daily.

## Running locally

Needs Node 20+ and `npm ci` (one small dependency, `jpeg-js`, to read card images).

```bash
node src/build.mjs          # skips if tcgcsv hasn't updated since the last build
node src/build.mjs --force  # rebuild anyway
```

It makes about 170 requests (1 per set for cards, 1 per set for prices), pausing 250 ms between them and identifying itself as `ArenaBoxData`, per [tcgcsv's usage guidelines](https://tcgcsv.com/docs). Card images for new alt arts are fetched from TCGplayer's CDN with a 120 ms pause; the first run fetched about 2,300, later runs only new cards'.

## Cloudflare setup

The job creates the Pages project on its first deploy. The deploy steps are skipped until these repository secrets exist (Settings → Secrets and variables → Actions):

- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN`: a token with the **Cloudflare Pages: Edit** permission.

The Pages project is named `arena-box-data`, so the files are served at `https://arena-box-data.pages.dev/v1/manifest.json` until a custom domain is added.
