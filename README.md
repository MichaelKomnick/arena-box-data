# arena-box-data

The Union Arena card catalog behind the [ArenaBox](https://github.com/MichaelKomnick/arena-box) app. The app's website is [arenabox.michaelkomnick.me](https://arenabox.michaelkomnick.me).

**The ArenaBox beta is public:** anyone can join on TestFlight, up to 100 people, and everyone in it gets a free ArenaBox Pro code when the app launches. [Get the beta on TestFlight](https://testflight.apple.com/join/VcuyNvYm).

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
4. **The card picture.** The energy cost sits in a frame in the top-left corner, filled with the card's color (`src/color.mjs`). The frame's shape depends on the card type: a hexagon on Characters, a diamond on Events, a square on Sites. The color is sampled from a small diamond in the middle, which fits inside all three (a hexagon-shaped sample was tested and read exactly the same). A reading only counts as sure when the frame's black cost number shows. Art covering the frame, or a gold promo frame, doesn't count. If the frame can't be read, the color of the energy circles at the bottom right is used (`src/picture.mjs`, 99.95% right on 5,830 sure readings).

Both picture readings are also compared with the data's color, and a disagreement is flagged.

`npm run check-colors` tests the picture reading against every card whose color the data already gives. It was 99.95% right on 5,723 sure readings when it was added. Picture readings are cached in `cache/color.json`, so each picture is downloaded once.

### When a card is flagged

The daily job keeps one open GitHub issue, **"Cards need a color check"**. It lists every card that has no color in the data (so its color was read from the picture, or couldn't be), or whose picture disagrees with the data. GitHub notifies you when the issue opens and when its list changes. Each row shows the card number, the color in use, why it's listed, and a link to a large picture.

To settle a card:

1. Look at the picture: the cost frame or the border shows the real color.
2. Open the issue's **fixes/colors.txt** link, or the file in this repository, and tap the pencil to edit it. This works in the GitHub app or a phone browser too.
3. Add one line at the bottom: the card number (the part after the "/", e.g. `RNK-1-097`, not `UE11BT/RNK-1-097`), a space, and the color. Anything after `#` is a note:
   ```text
   RNK-1-097 Red   # I Absolutely Can't Let Myself Lose!
   ```
   The color must be Red, Blue, Green, Yellow or Purple. The line covers every printing of that number.
4. Tap **Commit changes…** and commit directly to `main`.

The commit starts a fixes-only rebuild (`node src/build.mjs --fixes-only`). It doesn't contact tcgcsv. A few minutes later the new color is published, the card leaves the list, and the issue closes itself once the list is empty. The app picks up the change on its next catalog sync.

- **Confirming a correct guess:** to confirm a color the issue already shows correctly, add the line the same way.
- **To undo a fix:** delete its line.
- **If a line can't be read** (a typo in the color, say), the issue lists it at the top.

## Card details

The app sorts and filters by a card's details: `type`, `energy` (cost), `ap`, `bp`, `generatedEnergy`, `activationEnergy` and `trigger`. TCGplayer's data sometimes leaves one out (Puhat `HTR-1-014` had no energy cost) or gets one wrong (Nagisa Chiba `CGH-1-021` says AP 2; the card says 1). Each card number (all printings share their details) gets each detail from the first of:

1. **`fixes/details.txt`**, the hand-kept list of corrections and confirmations (see below).
2. **The data.** A printing missing a detail that another printing of the same card has gets it from that printing (alt arts like Woo Jinchul `SLG-1-004` R* sometimes lack one).
3. **The card picture**, when the data has nothing. A missing energy cost the picture can't read is set to 0, which is what it almost always means.

What each type should have: Characters `energy`, `ap`, `bp`, `generated`, `activation`; Events `energy`, `ap`, `activation`; Sites `energy`, `ap`, `generated`, `activation` (no BP). Action Points have none and aren't checked.

### Reading the picture

Every card puts its details in the same places (`src/picture.mjs`):

| Detail | Where |
| --- | --- |
| Energy cost | the number in the cost frame, top left |
| Type | the shape of that frame: a hexagon (Character), diamond (Event) or square (Site). The type label under the art moves with the length of the effect text, so it isn't read. |
| AP | the number after ACTION, under the frame |
| BP | bottom left (`3000`, `3000+`, `3000-`) |
| Energy made | the circles at the bottom right, each position read on its own (a colored circle, the ⊕, or nothing) |
| Trigger | the red TRIGGER label, and the tag of the effect above it (Active, Color, Special, Final, Draw, Get, Raid) |

Nothing reads letters. Each region is shrunk to a small patch and compared with the same patch on every card whose data gives that detail (never a printing of the same number); the details of the three closest-looking cards are the reading. A reading counts only when all three agree and the match is close. On the current catalog (`npm run check-pictures`), sure readings match the data 99.6% (energy cost) to 99.99% (type) of the time, and some of the rest are mistakes in the data. The energy circle's color is also a second witness for the card's color (see Card colors).

Each picture is downloaded once (the 600 px version) and kept as patches in `cache/picture.json`, so a daily run only downloads new cards' pictures. `cache/details-source.json` keeps TCGplayer's own value of every detail a fix, another printing or the picture changed, so a fixes-only rebuild starts again from the data.

### When a card is flagged

The daily job keeps a second open GitHub issue, **"Cards need a details check"**. It lists a card when:

- the data leaves out a detail (filled from the picture where it could be read, and said so),
- the picture of any printing disagrees with the data (each printing is read on its own, since an alt art can differ; the data is kept until you decide),
- the printings themselves disagree in the data (Viper `NIK-1-014`: Y on most, YY on the U*), or
- a printing is named differently from the others under its number, which usually means TCGplayer filed it under another card's number (Rukia Kuchiki (Release Event Winner) was under Dark Triad's `BCV-1-032`).

What the readers can't do: tell `+` from `-` in a BP (one short stroke, and few cards have `-`), so only whether a BP has a sign is compared. Promo pictures that TCGplayer shrinks inside the frame or crops differently, and art that hides a detail, can't be read; those are listed for you to confirm.

GitHub notifies you when the issue opens and when its list changes; it closes itself when the list is empty. On a normal day nothing changes, so you only hear about it when new cards need a look.

To settle a card, look at its picture (the issue links a large one) and edit **fixes/details.txt** the same way as colors. Add one line per detail: the card number (after the "/"), the detail, and its value. Anything after `#` is a note:

```text
HTR-1-014 energy 0          # Puhat
BLC-1-081 generated none    # Kenpachi makes no energy
CGH-1-021 ap 1              # the data says 2
```

- **Detail names:** `type` (Character, Event or Site), `energy`, `ap`, `bp` (like `3000`, `3000+` or `3000-`), `generated` (energy letters, like `PP` or `U+`: P Purple, R Red, U Blue, G Green, Y Yellow), `activation` (a color, like `Blue`), `trigger` (its trigger text, like `[Draw] Draw a card.`).
- **Confirming:** a line with the value the data (or the picture) already has confirms it, so the card leaves the list when the picture reading was wrong.
- **`none`:** says the card really has none of that detail.
- **One line, every printing:** it covers every printing of that number.
- **A printing under the wrong number:** `<TCGplayer product id> number <real number>`, like `630056 number UEPR/BLC-2-032`. The product id is the number in the printing's TCGplayer link (the issue gives it). A line with the number it already has confirms that a differently named printing belongs there (a release event variant, a misspelling).

The commit starts the same fixes-only rebuild as a color fix. **Undoing a fix:** delete its line. **A line that can't be read** is listed at the top of the issue.

## Running locally

Needs Node 20+ and `npm ci` (one small dependency, `jpeg-js`, to read card images).

```bash
node src/build.mjs          # skips if tcgcsv hasn't updated since the last build
node src/build.mjs --force  # rebuild anyway
node src/build.mjs --fixes-only   # redo only card details and colors on the files already built
npm run check-colors        # test the picture color reading against known colors
npm run check-pictures      # test the picture detail readers against the data (add --list for every difference)
```

It makes about 170 requests (1 per set for cards, 1 per set for prices), pausing 250 ms between them and identifying itself as `ArenaBoxData`, per [tcgcsv's usage guidelines](https://tcgcsv.com/docs). Card images are fetched from TCGplayer's CDN with a 120 ms pause, only for cards not yet in `cache/art.json` or `cache/color.json`, so daily runs only fetch new cards' pictures.

## Cloudflare setup

The job creates the Pages project on its first deploy. The deploy steps are skipped until these repository secrets exist (Settings → Secrets and variables → Actions):

- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN`: a token with the **Cloudflare Pages: Edit** permission.

The Pages project is named `arena-box-data`. The app reads the files from its custom domain, `https://arenabox-data.michaelkomnick.dev/v1/manifest.json`; the project's own address, `https://arena-box-data.pages.dev`, redirects there (a Bulk Redirect in the Cloudflare account), so every download goes through the michaelkomnick.dev zone and its rate limit.

## License

The code in this repository (`src/`, the workflow, and the hand-kept `fixes/`) is under [PolyForm Noncommercial 1.0.0](LICENSE.md): free for personal and other non-commercial use, including changing and sharing it; commercial use is not allowed. The card data, names, images and prices come from TCGplayer through [TCGCSV](https://tcgcsv.com), belong to their owners, and aren't covered by this license.
