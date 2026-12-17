# AGENTS.md

This is the canonical instruction file for this repository. Agent-specific files should point here instead of duplicating repository rules.

## Project Overview

Surfaced is a WebExtension (Manifest V3) that tracks cumulative infinite-scroll depth and shows gentle notifications when the user has gone too far down a page.
It targets Firefox desktop, Firefox for Android, and Chrome desktop, keeps all data local in the browser, and uses plain vanilla JavaScript/HTML/CSS with no external runtime dependencies.

## Key Invariants

- The extension stays offline: no analytics, no remote APIs, no background network features unless the product direction changes explicitly.
- Shared browsing behavior lives in `shared/` and must remain compatible with Firefox desktop, Firefox Android, and Chrome desktop builds.
- The unified AMO package is the primary Firefox release artifact; `android/manifest.json` is the source of truth for the unified Firefox manifest and version.
- Chrome desktop ships as a separate package with its own manifest in `chrome/manifest.json`.
- User settings persist only through `browser.storage.local`; do not introduce parallel persistence paths casually.
- Popup and notification UI are isolated with Shadow DOM; styling assumptions from the host page must not leak in.

## Start Here

Read these first before making significant changes:
- `README.md` — current product behavior, UX, and user-facing terminology
- `docs/adr-001-dual-platform-structure.md` — why shared logic and platform-specific UI are split this way
- `docs/adr-002-unified-package.md` — why the unified package exists and which manifest is authoritative
- `docs/adr-003-threshold-value-policy.md` — why thresholds are sanitized but not constrained to the recommended UI range
- `docs/adr-004-chrome-desktop-target.md` — why Chrome desktop is a separate package and how API compatibility is handled
- `docs/adr-005-scroll-delta-policy.md` — how large scroll jumps, resets, and virtual-list rebases are classified
- `docs/adr-006-awareness-only-reminders.md` — why in-page reminders dismiss but do not expose settings actions
- `docs/adr-007-threshold-drafts.md` — why typed thresholds are committed rather than saved per keystroke, and how a closing popup keeps them
- `docs/adr-008-unverified-session-state.md` — why a page keeps reminders quiet until the session pause state is verified, and how failed reads are retried
- `docs/adr-009-threshold-fields.md` — why threshold fields are localized text fields, how they read decimals, and how they fit long values
- `docs/adr-010-import-comparison.md` — how the import preview compares a backup with the stored settings, and why a confirmation names the settings it was compared with
- `docs/release-checklist.md` — automated and manual gates for a release candidate
- `build.sh` — packaging contract for desktop, Android, Chrome, and unified builds

## Commands

### Development

```bash
./build.sh
./build.sh desktop
./build.sh android
./build.sh chrome
./build.sh all
```

### Quality

```bash
bash -n build.sh
./build.sh
node --test --test-isolation=none tests/*.test.js
```

### Testing

```bash
node --test --test-isolation=none tests/*.test.js
node tests/browser-smoke.mjs
SURFACED_BROWSER=firefox node tests/browser-smoke.mjs
node tests/chromium-extension-smoke.mjs
```

Browser smoke tests use Playwright from the configured global module path. A physical Firefox for Android smoke test remains a manual release gate.

### Production

```bash
./build.sh
```

## Repository Structure

- `shared/` — cross-platform runtime code: content script, reminder view, background script, i18n, icons, popup dispatcher, persistent settings import page
- `desktop/` — desktop-specific manifest and popup implementation
- `android/` — Android-specific manifest and popup implementation; source of truth for unified release metadata
- `chrome/` — Chrome desktop manifest; reuses the desktop popup at build time
- `docs/` — ADRs and local implementation notes that explain non-obvious decisions
- `tests/` — `node:test`, browser harness, unpacked Chromium smoke, and build-package contract tests
- `dist/` — ignored generated ZIP artifacts; old releases are preserved and distinguished from the current release output
- `screenshots/` — store and listing screenshots

## Architecture Notes

- `shared/content.js` owns scroll-depth tracking, zone transitions, SPA reset behavior, and notification rendering. It tracks only while a background reply or broadcast has verified an active session and the newest settings have been read, including after a back/forward cache restore or a settings change while not tracking; failed or unanswered reads get a few bounded retries, never polling (ADR-008).
- `shared/background.js` owns serialized settings writes, popup threshold drafts, session pause, and badge updates from `SCROLL_DEPTH` messages sent by the content script.
- Popup threshold fields edit local drafts; only an edited field commits, and only a commit writes settings. A `runtime.Port` mirrors an uncommitted value so the background commits it if the popup closes. Threshold edits name the import generation kept in `storage.session`, so a completed import supersedes earlier edits (ADR-007). Tabs must keep reading only stored settings. Threshold fields are text fields with spin-button semantics that show and read numbers in the popup's language and size themselves to the value (ADR-009); do not turn them back into native number fields.
- `shared/extension-api.js` provides a small `browser.*` compatibility layer over `chrome.*` for Chromium-family builds.
- Popup changes are split by platform: `desktop/popup/*` and `android/popup/*`. The unified popup entry point is `shared/popup/popup.html` plus `shared/popup/dispatcher.js`.
- Chrome desktop reuses `desktop/popup/*`; `build.sh chrome` overlays the desktop popup into the Chrome package.
- The dispatcher selects `android/popup.html` or `desktop/popup.html` with `browser.runtime.getPlatformInfo()` and `location.replace()`. If popup routing changes, verify unified packaging as well.
- Popup CSS files are only shell/fallback styling. The actual popup UI is mounted and styled inside Shadow DOM from `popup.js`.
- Settings export remains in the popup. Settings import is owned by `shared/settings-import/`: desktop and Chrome open it in a new tab, while Android navigates the current extension tab. The import preview compares the backup with settings read through the background, never with defaults, and its confirmation sends that snapshot as `expected`, so the background refuses an import whose comparison is out of date (ADR-010).
- Notification host positioning and page placement are owned by `shared/content.js` inside the injected host and closed shadow root. The reminder card itself (styles, light/dark themes, depth icon, dismiss control) lives in `shared/reminder-view.js`, which the popup preview also uses; the popup's three reminder levels reuse its depth icon and zone colors through `createDepthIcon` and `createDepthMarkStyles`. The preview shares the card's look, not its line wrapping: popup width and the desktop preview's opt-out from viewport-width rules still change the layout, so check reminder changes visually in both places.
- Current persisted settings keys are `scrollNotifierThreshold`, `scrollNotifierText`, `scrollNotifierEnabled`, `scrollNotifierDisabledDomains`, and `scrollNotifierSiteOverrides`.
- Locales live in `shared/_locales/{en,pl,fr}/messages.json`. Keep English, Polish, and French in sync when changing copy or adding UI strings.

## Workflow Rules

- Prefer changing `shared/` when behavior should match across Firefox desktop, Firefox Android, and Chrome desktop. Do not fork logic into platform directories without a clear UI or manifest reason.
- Treat the desktop and Android popups as intentionally separate UIs. Similar code is acceptable if it prevents platform-specific regressions.
- Treat Chrome desktop as a packaging/browser-API target unless Chrome-specific UX behavior proves necessary.
- When changing packaging, manifests, popup routing, or versioning, update the relevant ADR or README if the contract changed.
- If you bump the extension version for release work, update `android/manifest.json` first and keep `desktop/manifest.json` and `chrome/manifest.json` in sync.
- Do not add a bundler, framework, or dependency pipeline as a convenience refactor. This repo currently relies on static files and `build.sh`.
- Do not assume `docs/` is generated or throwaway. It is part of the maintained repository history.

## Quality Gates

Before considering a change done:
- Run `node --test --test-isolation=none tests/*.test.js` for shared runtime, capture, manifest, or build changes.
- Run `bash -n build.sh` if you touched the build script.
- Run `./build.sh` for any change that can affect the unified package.
- Run `./build.sh desktop` and/or `./build.sh android` when a platform-specific manifest or popup changed.
- Run `./build.sh chrome` when Chrome manifest, API compatibility, shared runtime, or desktop popup behavior changed.
- Run the relevant automated browser smoke and manually smoke-test browser/permission flows that the harness cannot exercise.
- Before tagging or publishing a release, complete `docs/release-checklist.md` and record any unavailable manual gate explicitly.

## Environment Blockers

Before debugging runtime issues:
- Load an unpacked build assembled from `dist/`; platform source manifests are overlays and do not form complete extensions by themselves. Popup routing differs between unified and platform builds.
- In Firefox, do not load a temporary copy into a profile that has Surfaced installed. Both use the same add-on ID, and removing the temporary copy clears the installed copy's `storage.local`. Use a separate profile.
- Content script changes usually require reloading the tab, not just reopening the popup.
- Background script changes require reloading the extension.
- Popup changes usually appear only after reopening the popup; Android-specific layout issues need verification on Firefox for Android, not desktop Firefox responsive mode alone.
- If the badge or notifications look wrong, check message flow between `content.js` and `background.js` before changing UI code.

## Agent-Specific Notes

- `AGENTS.md` is the source of truth for repository instructions.
- `CODEX.md` should remain a thin adapter that points back here and does not duplicate repository rules.
- If future agent-specific files are added, keep them short and point back here.
