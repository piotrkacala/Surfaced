# Capture Tooling

**Status:** Working notes for asset production  
**Last updated:** 2026-12-16

This repo now contains deterministic fixture pages and capture harnesses for Surfaced marketing assets.

## What is in the repo

- [fixtures/marketing/long-article.html](../../fixtures/marketing/long-article.html)
- [fixtures/marketing/feed.html](../../fixtures/marketing/feed.html)
- [fixtures/marketing/fixture-runtime.mjs](../../fixtures/marketing/fixture-runtime.mjs)
- [tools/capture/popup-harness.html](../../tools/capture/popup-harness.html)
- [tools/capture/popup-harness.mjs](../../tools/capture/popup-harness.mjs)
- [tools/capture/reminder-depths.html](../../tools/capture/reminder-depths.html)
- [tools/capture/reminder-depths.mjs](../../tools/capture/reminder-depths.mjs)
- [tools/capture/capture-assets.mjs](../../tools/capture/capture-assets.mjs)
- [tools/capture/scene-definitions.mjs](../../tools/capture/scene-definitions.mjs)
- [tools/capture/chrome-small-promo-tile.html](../../tools/capture/chrome-small-promo-tile.html)
- [tools/capture/encode-animations.sh](../../tools/capture/encode-animations.sh)

## Why this setup exists

The goal is to make screenshot and animation production:

- repeatable
- independent from third-party websites
- safe for public marketing use
- easy to refresh after UI changes

## Static fixtures

The fixture pages provide neutral long-scroll environments for reminder captures:

- `long-article.html` for editorial / reading contexts
- `feed.html` for card-based / feed-like contexts

They can render Surfaced reminder states from URL parameters.

`softPage=1` blurs and fades the placeholder page so the reminder stays the focal point; the title card and the reminder stay sharp. `desktop-reminder-context` and every `anim-reminder-depth` frame use it, so the page is already soft before the first reminder appears instead of changing with it. It is a capture-only choice: Surfaced never blurs real pages.

## Close-up scenes

A reminder is small next to a full `1280x800` page, and it nearly disappears in a store thumbnail. Close-up scenes are therefore captured with a `640x400` viewport at double pixel density. The saved image is still `1280x800`, but the page and the reminder appear twice as large, as they would at 200% browser zoom. The depth animation retains its original caption card. The GitHub preview uses its own 640 × 320 crop.

## Localized S1

To reproduce the approved Variant C, run these commands from the repository root with Playwright and its Firefox browser installed. Use `PLAYWRIGHT_MODULE_PATH` as described below if needed.

```bash
node tools/capture/capture-assets.mjs shot desktop-reminder-context
node tools/capture/capture-assets.mjs shot desktop-reminder-context pl
node tools/capture/capture-assets.mjs shot desktop-reminder-context fr
```

The optional final argument to `shot` selects a locale. English is the default for `shot`, `shots` and `shots-primary`. A scene without a translation rejects that language. `getStaticScene` resolves a scene’s localized parameters and output path without modifying the default scene. The same locale goes to Playwright and the fixture. Add new translations to the scene definition, keeping all caption and background fields together.

The outputs are `output/playwright/amo-s1-desktop-reminder-context.png` and the same filename under `output/playwright/pl/` and `output/playwright/fr/`. Review at 1280 × 800, 640 × 400 and 320 × 200. Promote each file to the corresponding path under [screenshots](final-assets.md#accepted-listing-screenshots). For pixel comparisons, use the same Firefox and system fonts as the originals (Firefox 151.0 on Linux, Playwright 1.61.1).

S1 uses a light theme and a 640 × 400 CSS viewport at 2× density. The fixture positions one localized article relative to the target scroll depth. Scrolling in small steps to `scrollScreens=7` earns exactly seven screens at `threshold=7`. The real content script creates the first reminder. Leave `text` unset so the message and dismiss label come from `shared/_locales/`.

The centered brand uses `shared/icons/icon.svg`. The large [waterline](../../fixtures/marketing/waterline.svg) belongs only to the fixture caption. The card’s smaller wave comes entirely from `shared/reminder-view.js`. Reduced motion keeps both SVG layers at rest. No experimental scripts or review files are needed.

## Localized gallery and tiles

Run the [full gallery commands](screenshot-scenes.md#runner-usage) to capture S1–S5 and the small Chrome tile in all three languages. `shots-primary pl` selects the Polish gallery. `shot chrome-small-promo-tile fr` renders only the French tile. Output paths mirror the language directories under `screenshots/`. The standalone tile uses the production reminder preview in the dark theme. The old `promo-tile-backdrop` scene remains available separately.

## Reminder depths

`reminder-depths.html` renders the real reminder card once per depth zone, through the same `shared/reminder-view.js` API as the popup preview and with the product's own messages. The labels are the scene's `threshold` and its multiples.

## Reduced motion

`capturePageOptions` emulates reduced motion for every capture, so the reminder skips its entrance animation and each frame shows a settled state. Waiting for the animation to end is not an option, because `document.getAnimations()` does not see into the reminder's closed shadow root.

## Popup harness

The popup harness renders the real popup UI inside a controlled `1280x800` composition. It supports:

- desktop or Android layout
- headline and subtitle copy
- threshold helper expanded state
- overrides list open state
- custom threshold and custom reminder text
- `popupZoom` to enlarge the popup, and `popupHeight` to give it a window-like height, so the popup fits the frame as a whole and scrolls inside like the real one
- `popupScroll=site` to fit the threshold and site controls through the entire manager button
- `popupScroll=editor` to fit the text field and preview below the header, measuring the section after localization
- `popupScroll=end` for older scenes that scroll to the bottom

The harness reads its strings directly from `shared/_locales/`; it does not maintain a second capture-only locale copy.

## Animation automation

The [scrolling demo](../../tools/capture/keep-scrolling.mjs) records a single English feed in one tab. Playwright scrolls four screens before the first frame, reaches seven screens, clicks the actual dismiss button and continues to fourteen. The content script controls the cards. The fixture supplies the pointer graphic, depth caption and background. Each frame checks the badge and card visibility.

```bash
node tools/capture/capture-assets.mjs frames anim-keep-scrolling
tools/capture/encode-animations.sh anim-keep-scrolling
```

The runner writes 120 PNGs to `output/playwright/anim-keep-scrolling/`. FFmpeg produces an eight-second 1280 × 800 MP4 at 15 fps and an 800 × 500 GIF at 10 fps in `output/animations/`. The original three motion scenes build each frame independently. Their encoder still accepts an optional frame rate.

## Capture runner

List available scenes:

```bash
node tools/capture/capture-assets.mjs list
```

Capture the default static set:

```bash
node tools/capture/capture-assets.mjs shots
```

Capture one still:

```bash
node tools/capture/capture-assets.mjs shot reminder-depths
```

Capture animation frames:

```bash
node tools/capture/capture-assets.mjs frames anim-preview-edit
```

Encode the three original sequences once their frames are available.

```bash
tools/capture/encode-animations.sh
```

## Scene checks

`testStoreScenes` in `tests/browser-smoke.mjs` reads what the scenes rendered, under the same `capturePageOptions` as the runner: reminder zone, lit chevrons, opacity, blur, focus, how much of the frame the hero reminder spans, the three depth cards and their messages, and whether each popup window and the reminder preview are fully in view. S1 checks cover all three locales, the depth badge, text fit, card geometry, a single resting wave with two layers, and PNG dimensions. The other checks cover localized gallery copy and popup framing, the tile, the social preview and a shorter run of the scrolling demo. Run only these scene checks with the following commands.

```bash
SURFACED_SMOKE_SCOPE=store-scenes node tests/browser-smoke.mjs
SURFACED_BROWSER=firefox SURFACED_SMOKE_SCOPE=store-scenes node tests/browser-smoke.mjs
```

## Playwright requirement

The runner uses Playwright but the repo intentionally does not ship a local `package.json` for it.

The supported path is:

1. install Playwright globally
2. point the runner at the global module path

Example:

```bash
npm install -g playwright
PLAYWRIGHT_MODULE_PATH="$(npm root -g)/playwright/index.mjs" node tools/capture/capture-assets.mjs shot reminder-depths
```

## Output location

Generated assets are written to:

```text
output/playwright/
output/animations/
```

Both directories are gitignored.

Approved public assets should then be copied into:

```text
screenshots/
screenshots/pl/
screenshots/fr/
screenshots/animations/
```

See [final-assets.md](final-assets.md) for the current accepted set.
