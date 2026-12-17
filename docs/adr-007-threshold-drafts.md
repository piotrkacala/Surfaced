# ADR-007: Threshold drafts are committed, not saved per keystroke

**Date:** 2026-12-13
**Status:** Accepted

## Context

The popup used to save every valid intermediate threshold. Open tabs applied
each saved value after a 500 ms settle window. Typing `12` slowly over a
threshold of `7` therefore applied `1` for a moment: every tab more than one
screen deep showed a reminder and a badge. A tab opened in that moment read the
`1` without any delay.

The popup must still keep a value the user typed just before closing it. The
browser gives a closing popup no dependable last moment to send it, so work
started during teardown may never arrive.

Popups also stay open while settings change elsewhere: in another popup, or
through the settings import page. Messages on a port and ordinary settings
messages are separate channels with no ordering between them.

## Decision

### Editing and commit

Typing in the global or current-site threshold field edits a local draft. A
field is *dirty* from the user's first edit until that edit is committed or
discarded. Only a dirty field commits, by:

- Enter;
- the field's `change` event, when a changed field is left;
- leaving the field;
- closing the popup.

The `−` and `+` steppers, and the ArrowUp and ArrowDown keys in the field,
commit at once (ADR-009). They step from the draft of a dirty field, or else
from the saved value, never from whatever an untouched field happens to show.

A commit writes once, through the same settings messages and serialized
background store as the popup's other controls. Tabs read only stored
settings, so a draft never reaches a tab, a badge, or a new or restored page.

- A draft is the field's text, read in the popup's language by the rules of
  ADR-009 and the finite-positive rule of ADR-003. Empty, unparsable,
  ambiguous, zero, and negative values are not drafts. Leaving or committing such a field restores the saved
  value, and closing the popup keeps the saved value.
- Focusing, tabbing through, or leaving an untouched field never writes, even
  if it shows an outdated value.
- Escape on a dirty field discards the edit and keeps the popup open.
  Otherwise, Escape keeps its native behavior.
- While the field has focus, a stepper press keeps focus there, so the typed
  value is not committed on its own first.
- Leaving the field by pressing a pointer on another control commits when
  that press ends: on its release, before its click acts. A commit refits the
  field to the value it then shows, often much shorter (ADR-009), and rewrites
  the site manager's summaries. Made at the press, it moved the pressed
  control away from a pointer still held down, and the click was lost. A
  press that ends without a release, because it became a drag or a context
  menu, a key was pressed, or the popup lost focus, commits then. Leaving the
  field from the keyboard commits at once.
- The site manager keeps its explicit Save. Its editor is not mirrored.

### Keeping a draft when the popup closes

While a dirty field holds a valid draft that differs from the saved value, or
a committed value awaits its confirmation, the popup mirrors it to the
background over a `runtime.Port` named `surfaced-threshold-draft`. The popup
sends the value while it is editing, never at teardown. The background keeps
the latest value per popup and field, in memory only. When the port
disconnects because the popup closed, the background commits what remains.

The popup opens the port lazily and disconnects it once nothing is mirrored,
so an open popup does not keep the background alive.

### Consistency rules

**Settings generation.** The background counts completed imports in
`storage.session`, so the count survives a service worker restart but not a
browser restart. It is not a persistent setting and is not exported. An import
is one job in the serialized write queue:

1. reserve the next number in `storage.session`;
2. write the five settings;
3. only then adopt the number and announce the import.

If the reservation fails, the import fails before anything changes. If the
settings write fails, the reserved number is returned. If even that fails,
the stored count stays one ahead, which can only reject older edits. The
stored count is therefore never below a generation any popup has seen, and
the background never reports a lower generation than before.

**One import at a time.** The replacement lock covers the whole job,
counter included. Another import, and any other settings write, is refused
while it runs; the import page reports that it could not save. Each import's
reply and broadcast carry the snapshot and the generation of that import. A
failed import changes nothing and is not announced.

**An unreadable counter.** A missing counter is a successful read of `0`, as
on first use. A read that fails leaves the generation unknown, and is not
remembered: the next read or generation-sensitive write tries again. While
the generation is unknown:

- settings still load;
- writes that name no generation, such as reminder text or switches, still
  apply;
- replies carry no generation;
- writes that do name one are refused rather than checked against a guess.

Those writes are threshold commits, close commits, removal confirmations,
site-manager saves, the custom-value switch, and imports. If the counter stays
unreadable, threshold edits and imports cannot be saved until it reads again.

A popup that opened while the counter was unreadable knows no generation. An
edit begun there names none and can never be checked, so the background
refuses it with the same error even after the counter reads again; it is never
taken as superseded by an import. The popup does not let such an edit start:
the first keystroke in a threshold field is undone at once, so a typed value
cannot be lost quietly, for example when the popup closes.

**Refused or failed.** A write the background refused before accepting it is
different from an accepted write that failed to save:

- *Failed to save:* the store keeps the accepted settings as its desired
  state, and the popup's Try again writes them again and reports the save.
- *Refused, or no longer held:* nothing of the change is held anywhere. The
  popup says that the change was not saved and must be made again; its
  Try again only reads the settings again and reports no save. The store's
  write retry refuses (`SETTINGS_WRITE_NOT_PENDING`) when no failed write is
  pending, for example after a restarted background reloaded the stored
  settings or an import replaced them, so a retry never rewrites stored
  settings as if it had saved a change.

A read whose reply names no generation cannot replace what a popup that knows
one shows. After a refusal in such a popup, Try again shows the settings only
once a read names the generation again. Nothing replays the refused edit.

**Edits name their generation.** When a field becomes dirty, the popup records
the generation it knows. That edit's mirrored drafts and its commit carry it.
So do these writes:

- a stepper commit;
- a Save or **Use global threshold** in a site-manager editor, with the
  generation from when the editor opened;
- a confirmed removal, with the generation from when the confirmation opened;
- turning a custom site value on or off, which writes the global threshold the
  popup shows.

The background rejects such a write, including a close commit, whose
generation is not the current one. A rejected write changes nothing; its
reply carries the current settings.

**An import supersedes earlier editing.** After an import, the background
broadcasts the imported settings and generation to extension pages. A popup
that hears the broadcast, or sees a newer generation in any reply, drops every
threshold edit, closes any site-manager editor or removal confirmation, and
shows the imported settings. Edits that popup starts afterwards carry the new
generation and apply normally. The following can never replace an import:

- drafts the background already holds;
- drafts still in transit;
- drafts another popup's commit overtook;
- edits in a popup that has not refreshed yet.

**Reply freshness.** Replies and broadcasts can arrive late and in any order.
A popup classifies each reply once, before anything applies it:

- *Newer generation:* an import the popup missed; the popup shows it as above.
- *Current generation:* the reply may update the popup. Only the reply to the
  popup's latest write applies its settings. Threshold fields and current-site
  switches with an edit in progress keep the edit.
- *Older generation:* the reply left the background before an import the
  popup already shows. It changes nothing: no settings, status, or error. Its
  draft acknowledgement still releases the mirrored value by id.
- *Unknown generation* (an unreadable counter): it may report success or
  failure, but never replaces the settings shown once a generation is known.

The first load, Retry, export, and every write follow these rules. A popup
accepts a broadcast only if it is newer. Because the background never moves
backwards, a rejection reply is never a reason to adopt a lower generation.

**Draft identity.** Each popup has a random session id. Each draft message,
including clearing with no value, has an id that only grows. The background
ignores a message whose id is not newer than one it has seen for that popup
and field, so a late message cannot replace a newer one. A commit, or turning
a custom site value on or off, names the popup and the id it settles. It
supersedes that popup's own drafts up to that id, whichever channel arrives
first. The popup also releases a mirrored value by id once the write is
confirmed, never by comparing numbers, so a newer edit back to the same value
is not lost.

**Two contexts, same field, same generation.** The later commit wins.
Closing a popup counts as committing at that moment. One popup's commit
therefore never discards another popup's draft: that draft commits if its
popup later presses Enter, leaves the field, or closes. Other edits, such as
reminder text or switches, carry no generation and apply on top of the
current settings.

**Restarts.** If the port disconnects while a value is mirrored, the popup
reconnects and mirrors the same draft again. This happens when an idle service
worker stops, for example. The draft keeps its id and generation. Each
connection starts with a `ready` greeting. After two disconnects without a
greeting in between, the popup stops retrying. The restarted background reads
the counter before it checks any generation-sensitive write.

A failed close commit leaves the store in its write-error state with the value
as the desired state, so the next popup offers Retry. While an import is being
recorded, other writes, including close commits, give way to it.

No persistent key, permission, or dependency is added.

### Settle window

The content script still reloads settings 500 ms after the last change. The
window is no longer needed for drafts: the extension smoke tests also pass with
it set to `0`. It stays because it coalesces bursts of committed writes, such
as rapid stepper clicks, or leaving a site field and then turning its custom
value off.

## Rejected alternatives

- **A longer settle window:** a slower typist still crosses it, and new tabs
  never wait for it.
- **Committing only from the popup's blur or `pagehide`:** depends on teardown
  delivery.
- **Saving drafts in `storage.local` with a marker:** adds a sixth key, and
  every tab would have to filter it.
- **Committing over the port:** its order against other settings messages is
  not guaranteed. A custom site value turned off right after leaving its field
  could come back.
- **Comparing threshold values to detect stale edits:** an import or another
  popup can restore the same number, so values cannot show which edit is older.
- **Per-field revisions advanced by every commit:** a popup committing quickly,
  for example with repeated stepper clicks, would reject its own next commit
  before the previous reply arrived.
- **Discarding every popup's drafts when one popup commits:** a closing popup
  would then lose a draft that the same popup's Enter would have saved.

## Consequences

- Open tabs, new tabs, and restored pages only ever apply committed thresholds.
- An open popup shows imported settings, and an import is never undone by a
  popup that was open during it.
- A popup that closes between a commit's write and its confirmation can write
  the same value twice. The final settings are unchanged.
- An import started while another is still being recorded is refused, not
  queued; the user can confirm it again.
- While `storage.session` cannot be read, threshold edits and imports are
  refused; other settings keep working. A popup opened in that state learns no
  generation: typing in a threshold field, a stepper, the custom-value switch
  and a site-manager save say that the change was not saved and offer to read
  the settings again. Once a read names the generation, edits apply normally.
- A user whose change was refused enters it again; the popup says so.
- An export read that an import overtakes still exports what it read; the
  popup keeps showing the import.
- If a popup misses the broadcast and nothing else replies to it, an untouched
  field keeps showing the old value until its next settings reply. Leaving the
  field writes nothing.
- Reminder text typed in a stale popup applies over an import, like any other
  later edit.
- In Chromium, if the service worker has already stopped and the popup closes
  within a few milliseconds of the first keystroke, the browser can drop the
  wake-up message. This predates drafts and affects the popup's other writes
  equally. Closing after 50 ms works.
- Automated tests open the popup page in a tab. Closing the real toolbar popup
  by clicking elsewhere, Escape on a real popup, and Firefox for Android stay
  manual release checks.
