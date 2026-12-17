# Changelog

## 1.5.0 — 2026-12-16

- Reminders end with a small wave in the color of their depth. It moves twice
  and settles, and stays still if you prefer reduced motion.
- The popup shows when your three reminders come, such as at 7, 14 and 21
  screens, and whether the current site follows the default, has its own
  threshold or has reminders off. Turning Surfaced off no longer fades the
  settings.
- A typed threshold applies only when you press Enter, leave the field, use −
  or +, or close the popup, so open tabs never react to a half-typed number.
  Escape cancels it. Threshold fields write decimals the way your language
  does, accept a point or a comma, and show long values in full.
- The import page names the backup and its date and shows what would change,
  site by site, before you confirm. If your settings change after you choose
  the file, nothing is replaced and the page asks you to review the new
  comparison. A saving import can no longer be cancelled halfway, and an
  unanswered one is no longer reported as a damaged backup.
- Settings close to the 256 KiB backup limit export as compact JSON instead of
  failing, and the import page warns about a backup Surfaced could not export
  again.
- Fixed reminders and badges coming back while Surfaced was paused, a dismissed
  reminder returning after an unrelated settings change, and scroll depth
  changing after a window resize.
- Fixed long site addresses and thresholds running past the popup's edge,
  switches disappearing in high contrast themes, buttons moving while held,
  and a slow popup with many saved sites.
- The reminder text preview shows when a message needs more than three lines.
  Polish and French use the full localized extension name, and two Polish
  texts read more naturally.

## 1.4.1 — 2026-11-11

- Renamed the extension to Surfaced – Infinite Scroll Reminder, keeping the short
  Surfaced brand in the popup and settings import page.
- Kept in-page reminders out of printouts and saved PDFs.
- Refined the extension descriptions, Polish reminder text, and store listing copy.
- Refreshed the store screenshots, animations, and repository social preview.

## 1.4.0 — 2026-11-05

- Redesigned the popup, in-page reminder, and settings import page with a calmer
  look: light by default, dark when the browser prefers it.
- Reminders now show depth by lighting one more chevron and moving to a deeper
  blue, instead of amber and red; looping animations are gone.
- Reorganized the popup around the threshold and current site, with a quieter
  pause action and a compact export and import row.
- Simplified the saved site manager: each site shows its state and threshold,
  with a plain editor and a clear note that removing a site's settings returns
  it to the global ones.
- Refreshed the extension icon and toolbar badge color to match.
- Fixed pages reopened with Back or Forward missing pause and resume changes
  made on another page. Restored pages also show the toolbar badge again
  when appropriate.
- Fixed reminders and toolbar badges briefly appearing in other tabs while
  you were still typing a new threshold.

## 1.3.1 — Not published

Included in 1.4.0.

- Fixed pages restored with Back or Forward ignoring a session pause or resume
  made while they were away, including a complete pause and resume, which now
  starts a fresh cycle; restored pages now also bring back their badge.
- Fixed partially typed thresholds briefly showing reminders and badges in
  every open tab; tabs now apply settings changes once typing settles.

## 1.3.0 — 2026-09-20

- Added complete French localization for the extension, import flow, and store
  listing copy.
- Added a dedicated local page for validating, previewing, and importing a
  complete settings backup.
- Simplified in-page reminders to a smaller source icon, message, and dismiss
  control; Pause and site settings remain in the popup.
- Fixed exact fractional threshold editing and display, including decimal-safe
  `0.5` stepper changes.
- Improved settings reliability when changes, imports, and retries happen from
  multiple extension pages.
- Prevented exports larger than the import limit and refreshed settings before
  export.
- Fixed reminder zone reconciliation, trailing-dot hostname matching, and
  notification-host isolation from ordinary page CSS.
