# Final Marketing Assets

**Status:** Repository assets for review\
**Last updated:** 2026-12-16

The approved Variant C opening graphics are unchanged. The rest of the gallery, the small Chrome tiles, the GitHub preview and the scrolling demo are ready for review in the repository. Store uploads and publication are separate steps.

## Repository policy

Track these in git:

- final approved listing screenshots in `screenshots/`
- final approved animations in `screenshots/animations/`
- capture fixtures and tooling in `fixtures/marketing/` and `tools/capture/`
- supporting copy and planning docs in `docs/marketing/`

Keep these out of git:

- generated frame sequences in `output/playwright/`
- transient encoded files in `output/animations/`
- build artifacts in `dist/`

In short: `output/` is the working area, `screenshots/` is the canonical checked-in asset set.

## Accepted listing screenshots

Use the same filenames in [English](../../screenshots/), [Polish](../../screenshots/pl/) and [French](../../screenshots/fr/). Each image is 1280 × 800. AMO uses all five in order. Chrome Web Store uses the first four.

| File | Purpose | Source scene |
|---|---|---|
| `amo-s1-desktop-reminder-context.png` | First reminder at seven screens | `desktop-reminder-context` |
| `amo-s2-reminder-depths.png` | Three levels at 7, 14 and 21 screens | `reminder-depths` |
| `amo-s3-desktop-site-settings.png` | Default of 7 and forum threshold of 11.5 | `desktop-site-settings` |
| `amo-s4-desktop-custom-preview.png` | Editable first reminder and matching preview | `desktop-custom-preview` |
| `amo-s5-android-popup.png` | Dark Firefox for Android popup, captured in the harness | `android-popup` |

The large waterline is part of the marketing background. The smaller wave is the real reminder decoration at rest. See [capture commands](screenshot-scenes.md#runner-usage) and [scene details](screenshot-scenes.md). A physical phone check remains outstanding.

The optional `site-settings-list` (s6) scene can still be rendered, but it is not part of the accepted set.

## Chrome promo tile

Use `chrome-small-promo-tile.png` from the same language directory as the desktop screenshots. The `chrome-small-promo-tile` scene renders a 440 × 280 dark tile with the real first reminder preview.

## Repository preview

The English `github-social-preview` scene produces `screenshots/github-social-preview.png` at 1280 × 640. The Surfaced name is the largest text in the thumbnail.

## Animations

| File | Purpose | Source scene |
|---|---|---|
| `screenshots/animations/anim-keep-scrolling.gif` | English README demo, 800 × 500 | `anim-keep-scrolling` |
| `screenshots/animations/anim-keep-scrolling.mp4` | Dismiss at seven, continue to fourteen, 1280 × 800 | `anim-keep-scrolling` |
| `screenshots/animations/anim-preview-edit.mp4` | Editing the first reminder text in the popup | `anim-preview-edit` |
| `screenshots/animations/anim-preview-edit.gif` | Editing the first reminder text in the popup | `anim-preview-edit` |
| `screenshots/animations/anim-reminder-depth.mp4` | Reminder escalation across depth zones | `anim-reminder-depth` |
| `screenshots/animations/anim-reminder-depth.gif` | Reminder escalation across depth zones | `anim-reminder-depth` |
| `screenshots/animations/anim-site-override.mp4` | Enabling and tuning a site-specific threshold override | `anim-site-override` |
| `screenshots/animations/anim-site-override.gif` | Enabling and tuning a site-specific threshold override | `anim-site-override` |

The README embeds the eight-second GIF and links to the MP4 and the original three-level video. The build excludes all marketing media.

## Refresh workflow

1. Render stills or frame sequences into `output/` with `tools/capture/capture-assets.mjs`.
2. Follow the [encoding instructions](capture-tooling.md#animation-automation) for the chosen sequence.
3. Review the generated output.
4. Promote approved assets into `screenshots/` or `screenshots/animations/`.
5. Update this document if the accepted set changes.
