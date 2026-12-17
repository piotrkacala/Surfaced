# ADR-010: The import preview compares the backup with the stored settings

**Date:** 2026-12-14
**Status:** Accepted

## Context

The settings import page used to show only the imported values and two counts:
disabled sites and site overrides. Two different backups could show the same
counts, so a user could not tell which sites would lose a rule. The page also
did not say which file it showed or when that backup was made.

The preview opens before the user confirms, and the settings can change while it
is open: in the popup, in another import tab, or in the moment between the click
and the write. A confirmation based on settings that are gone would let the
user confirm something they did not see.

A confirmation can also go unanswered. The background may have stopped, or the
reply may be lost after the write started. The page then cannot know whether
the import landed, and the old page reported such a failure as a damaged backup.

## Decision

**What the preview shows.** The file name and the backup's own `exportedAt`
date, formatted for the UI language, never the file's modification time. Then
one row for each of the threshold, the reminder text, the global switch and the
site rules, each marked Changed or Unchanged in words, with the current and the
imported value side by side when they differ. Site rules are compared per
hostname: a hostname has at most one entry, whether it is disabled, has a
custom threshold, or both. A hostname is **removed** when it has rules now and
none after the import, **new** in the reverse case, and **changed** when it has
rules on both sides that differ in any part. A site that keeps reminders off
but loses its custom threshold is therefore changed, not removed. The three
counts add up to the number of affected sites. Session pause is not part of the
comparison.

Reminder text is shortened at a grapheme boundary after 280 graphemes.
When a value is shortened, a disclosure expands the full text in place.
The page wraps long words and inserts the values as plain text.

**Site details are bounded.** The per-site list is collapsed by default and has
no rows until it is opened. It then shows the first 50 sites of each group and
adds 200 more per Show more, moving focus to the first new site. Collapsing
removes the rows again.

**The comparison observes the background store.** All reads from the import
page send `SURFACED_SETTINGS_GET` with `forImport: true`. The store waits for
queued writes and accepts the restored snapshot after a failed replacement
rolls back. If a failed ordinary write still has a desired value pending, the
store keeps it for the popup's Retry and refuses to supply a comparison
(`SETTINGS_WRITE_UNSAVED`). The page tells the user to retry saving the edit in
the popup and check again. A forced settings read also preserves a pending edit.
The page only compares a complete snapshot that passes
`validateSettingsSnapshot`. On any read failure, it keeps the backup's
identity, withdraws confirmation and offers another read.

**The comparison is taken when the file is chosen.** The page reads the
settings once per file and keeps that comparison on screen until the user acts.
It does not follow storage changes and does not poll, so the preview never
changes under the user's eyes or pointer.

**Every confirmation names the settings it was compared with.** The replace
message carries `expected`, the exact snapshot behind the visible comparison.
The store compares it with its in-memory state, which already includes every
accepted edit, inside the same synchronous step that takes the replacement
lock. If they differ, it refuses with `SETTINGS_CHANGED` before anything is
written and before the import generation (ADR-007) is reserved.

**A stale confirmation leads to a new review.** After `SETTINGS_CHANGED` the
page keeps its write lock while it reads the settings again, shows the new
comparison and says that nothing was replaced. Replace settings gives way to a
separate Review changes button, so the second press of a double click cannot
confirm a comparison nobody has seen. Review changes moves focus back to the
preview heading and restores Replace settings, whose next confirmation names
the new snapshot. If the settings change again, the same check refuses again.
The page never sends a confirmation on its own. If the new read fails, the
comparison is withdrawn and Try again reads once more; a comparison recovered
this way still needs Review changes first.

**Late answers are dropped.** Each new file, Cancel and restart advances a view
revision, and a read that started under an older revision changes nothing.
Within one view, reads cannot overlap: Try again is unavailable while its read
is pending, and the write lock covers the reads that follow a confirmation.

**The confirmation reply establishes the outcome.** A successful reply
confirms the replacement. `SETTINGS_CHANGED` confirms a stale comparison
and any other explicit error means the write was refused or rolled back.
`IMPORT_*` codes produce invalid-backup messages. If the reply is missing
or unusable, the page keeps its write lock through an observational read.
It reports whether the settings matched the backup at that check, differed,
or could not be read. All three messages say the import went unconfirmed
because the read only describes the state at the time of the check.
Check again reads the settings only. Starting a new import requires
selecting a file and confirming its comparison again.

**A backup Surfaced could not export again is imported with a warning.**
Exports are indented JSON and fall back to compact JSON of the same envelope
only when the indented file would pass the 262,144-byte import limit. That
keeps backups such as 13,000 sites exportable, but a valid file near the limit
can still hold settings that cannot be written out again: an external backup
of exactly 262,144 bytes that writes the threshold as `1e3` needs one byte
more once it is exported as `1000`. When
the page reads a file, it asks `serializeSettingsExport` once whether the
validated settings fit, with a new export date rather than the backup's own
`exportedAt`, whose length may differ. Only `EXPORT_FILE_TOO_LARGE` counts.
The answer is stored with the selected backup, not with the comparison: a
comparison read again after a refused confirmation, Review changes, a failed
read and its recovery, and an unconfirmed outcome keep the warning without
serializing again, while a new
file, Cancel, a completed import and a restart clear it. The warning sits
above the actions and describes Replace settings while shown. It is advice,
not an error. It does not change the confirmation, its `expected` snapshot or
the number of clicks.

## Consequences

- Choosing a file costs one settings read before the preview appears. The page
  says "Checking the backup…" meanwhile.
- A popup edit made while the preview is open shows only after the user
  confirms: the confirmation is refused, nothing is written, and the page shows
  the new comparison for a fresh review and confirmation. The user learns of
  the change one click later than a live preview would show it.
- Choosing a file serializes its settings once more, at most two strings of
  about 256 KiB, to decide on the warning.
- Unit coverage: `tests/settings-import-page.test.js` and the store tests in
  `tests/settings-import-export.test.js`. Browser coverage:
  `testSettingsImportComparison` and `testSettingsBackupSizeLimit` in the
  `import-export` scope of `tests/browser-smoke.mjs`.
