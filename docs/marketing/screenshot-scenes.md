# Screenshot Scenes

**Status:** Repository gallery for AMO and Chrome Web Store review\
**Last updated:** 2026-12-16

This file is the human-readable companion to [tools/capture/scene-definitions.mjs](../../tools/capture/scene-definitions.mjs). See [capture tooling](capture-tooling.md) for the Playwright setup.

AMO uses these five primary scenes. Chrome Web Store uses the first four, because the Chrome package has no Android popup.

Each language has five 1280 × 800 images. Use `screenshots/` for English, `screenshots/pl/` for Polish and `screenshots/fr/` for French. S2–S5 pair a localized headline and short explanation with an enlarged view of the interface. The large wave belongs to the artwork. Each reminder carries its own smaller wave.

## Primary set

### 1. `desktop-reminder-context`

Approved Variant C shows the first reminder after exactly seven screens. The centered icon and brand sit above a one-line headline. The number and unit are teal. Each supporting sentence has its own line.

| Language | Headline | First line | Second line |
|---|---|---|---|
| EN | A reminder after 7 screens | You choose the number of screens. | You can always keep scrolling. |
| PL | Przypomnienie po 7 ekranach | Ty wybierasz liczbę ekranów. | Możesz przewijać dalej. |
| FR | Un rappel après 7 écrans | Vous choisissez le nombre d’écrans. | Vous pouvez continuer à faire défiler la page. |

A large marketing waterline divides the light header from a softened feed in the same language. The production card sits near the bottom, with one lit chevron, its default local message, a dismiss button and its own resting wave. The [three approved PNGs](final-assets.md#accepted-listing-screenshots) are ready in the repository. The following AMO captions are separate from the text inside each image.

- AMO caption EN: `A gentle reminder helps you notice how far you’ve scrolled.`
- AMO caption PL: `Dyskretne przypomnienie pomaga zauważyć, jak daleko przewijasz.`
- AMO caption FR: `Un rappel discret vous aide à remarquer jusqu’où vous avez fait défiler la page.`

### 2. `reminder-depths`

- Output: `amo-s2-reminder-depths.png`
- Goal: show the three reminder levels and when each appears
- Composition: the real reminder card rendered once per depth zone with localized product messages and labels for 7, 14 and 21 screens. Longer messages in Polish and French can wrap to two lines
- AMO caption EN: `Follow-up reminders appear at twice and three times your chosen depth.`
- AMO caption PL: `Kolejne przypomnienia pojawiają się przy dwu- i trzykrotności wybranego progu.`
- AMO caption FR: `Les rappels suivants apparaissent à deux puis trois fois la profondeur choisie.`

### 3. `desktop-site-settings`

- Output: `amo-s3-desktop-site-settings.png`
- Goal: show the reminder depth and per-site control in one popup view
- Composition: the desktop popup shows a default of 7 screens and a threshold of 11.5 for forum.example (11,5 in Polish and French). The site manager button is fully visible
- AMO caption EN: `Choose your reminder depth, then adjust it or turn Surfaced off on any site.`
- AMO caption PL: `Wybierz próg przypomnienia, a potem zmień go lub wyłącz Surfaced na dowolnej stronie.`
- AMO caption FR: `Choisissez votre seuil, puis ajustez-le ou désactivez Surfaced sur n’importe quel site.`

### 4. `desktop-custom-preview`

- Output: `amo-s4-desktop-custom-preview.png`
- Goal: show the editable first reminder and live preview
- Composition: the editor starts below the header, with the site manager scrolled out of view. The localized example is the same in the text field and the card
- AMO caption EN: `Write your own first reminder and preview how it will look.`
- AMO caption PL: `Napisz własną treść pierwszego przypomnienia i sprawdź, jak będzie wyglądać.`
- AMO caption FR: `Personnalisez le texte du premier rappel et prévisualisez son apparence.`

### 5. `android-popup`

- Output: `amo-s5-android-popup.png`
- Goal: show where to set the threshold in Firefox for Android
- Composition: the Android popup in the dark theme as a phone-height window on the same light background, rendered in the capture harness rather than on a device
- AMO caption EN: `Adjust your reminders in Firefox for Android, too.`
- AMO caption PL: `Dopasuj przypomnienia do siebie także w Firefoksie na Androidzie.`
- AMO caption FR: `Réglez aussi vos rappels dans Firefox pour Android.`

## Optional scene

### 6. `site-settings-list`

- Output: `amo-s6-site-settings-list.png`
- Goal: show saved per-site settings management

## Other assets

### `chrome-small-promo-tile`

- Output: `chrome-small-promo-tile.png`
- Goal: `440x280` small promo tile
- Composition: the brand, a seven-screen example and the real dark first-level reminder preview in the selected language. The tile renders independently

### `github-social-preview`

- Output: `github-social-preview.png`
- Goal: `1280x640` repository social preview, with the Surfaced name above a smaller English headline and the real first reminder

## Runner usage

List scenes:

```bash
node tools/capture/capture-assets.mjs list
```

Render S1 in English, Polish and French in that order.

```bash
node tools/capture/capture-assets.mjs shot desktop-reminder-context
node tools/capture/capture-assets.mjs shot desktop-reminder-context pl
node tools/capture/capture-assets.mjs shot desktop-reminder-context fr
```

Render all three galleries, the matching tiles and the English social preview.

```bash
for locale in en pl fr; do
  node tools/capture/capture-assets.mjs shots-primary "$locale"
  node tools/capture/capture-assets.mjs shot chrome-small-promo-tile "$locale"
done
node tools/capture/capture-assets.mjs shot github-social-preview
```

## Source of truth

If captions, filenames, or scene parameters diverge, the canonical source is:

- [tools/capture/scene-definitions.mjs](../../tools/capture/scene-definitions.mjs)
