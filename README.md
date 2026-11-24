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

**Foil Action Points:** TCGplayer prices Action Points both Normal and Foil under one product. They're published as two printings: the card (Normal price) and a copy with id `<id>-foil`, name `"<name> (Foil)"` and `foilOf: "<id>"` (Foil price). Other cards TCGplayer prices both ways (the starter decks' SRs, two promos) are the same card either way (every SR is foil), so they keep only the Normal price.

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
- `color`: the card's color (Red, Blue, Green, Yellow or Purple); absent on Action Points. See [Card colors](#card-colors).
- Images stay on TCGplayer's CDN; swap `_200w` for `_in_1000x1000` for a larger image.
- A set's `hash` changes only when its cards change, so clients re-download a set only then. `prices.json` changes daily.

## Card colors

Each card gets one `color`, chosen per card number (all printings share it), from the first of:

1. **`fixes/colors.txt`**, the hand-kept list of corrections (see below).
2. **Generated energy** (`P` = Purple, `R` = Red, `U`/`B` = Blue, `G` = Green, `Y` = Yellow). This wins over activation energy, which is sometimes wrong.
3. **Activation energy**. Events only have this one.
4. **The card picture.** The cost diamond in the top-left corner is filled with the card's color (`src/color.mjs`). A reading only counts as sure when the diamond's black cost number shows. Art covering the diamond, or a gold promo diamond, doesn't count.

`npm run check-colors` tests the picture reading against every card whose color the data already gives. It was 99.95% right on 5,723 sure readings when it was added. Picture readings are cached in `cache/color.json`, so each picture is downloaded once.

### When a card is flagged

The daily job keeps one open GitHub issue, **"Cards need a color check"**. It lists every card that has no color in the data (so its color was read from the picture, or couldn't be), or whose picture disagrees with the data. GitHub notifies you when the issue opens and when its list changes. Each row shows the card number, the color in use, why it's listed, and a link to a large picture.

To settle a card:

1. Look at the picture: the cost diamond or the border shows the real color.
2. Open the issue's **fixes/colors.txt** link, or the file in this repository, and tap the pencil to edit it. This works in the GitHub app or a phone browser too.
3. Add one line at the bottom: the card number (the part after the "/", e.g. `RNK-1-097`, not `UE11BT/RNK-1-097`), a space, and the color. Anything after `#` is a note:
   ```text
   RNK-1-097 Red   # I Absolutely Can't Let Myself Lose!
   ```
   The color must be Red, Blue, Green, Yellow or Purple. The line covers every printing of that number.
4. Tap **Commit changes…** and commit directly to `main`.

The commit starts a colors-only rebuild (`node src/build.mjs --colors-only`). It doesn't contact tcgcsv. A few minutes later the new color is published, the card leaves the list, and the issue closes itself once the list is empty. The app picks up the change on its next catalog sync.

- **Confirming a correct guess:** to confirm a color the issue already shows correctly, add the line the same way.
- **To undo a fix:** delete its line.
- **If a line can't be read** (a typo in the color, say), the issue lists it at the top.

## Running locally

Needs Node 20+ and `npm ci` (one small dependency, `jpeg-js`, to read card images).

```bash
node src/build.mjs          # skips if tcgcsv hasn't updated since the last build
node src/build.mjs --force  # rebuild anyway
node src/build.mjs --colors-only  # redo only card colors on the files already built
npm run check-colors        # test the picture color reading against known colors
```

It makes about 170 requests (1 per set for cards, 1 per set for prices), pausing 250 ms between them and identifying itself as `ArenaBoxData`, per [tcgcsv's usage guidelines](https://tcgcsv.com/docs). Card images are fetched from TCGplayer's CDN with a 120 ms pause, only for cards not yet in `cache/art.json` or `cache/color.json`, so daily runs only fetch new cards' pictures.

## Cloudflare setup

The job creates the Pages project on its first deploy. The deploy steps are skipped until these repository secrets exist (Settings → Secrets and variables → Actions):

- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN`: a token with the **Cloudflare Pages: Edit** permission.

The Pages project is named `arena-box-data`, so the files are served at `https://arena-box-data.pages.dev/v1/manifest.json` until a custom domain is added.
