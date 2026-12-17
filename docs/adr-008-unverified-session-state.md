# ADR-008: An unverified session state keeps reminders quiet

**Date:** 2026-12-13
**Status:** Accepted

## Context

Session pause lives in the background, in `browser.storage.session`. A content
script learns it from a `GET_SESSION_STATE` read when it starts, and from
`SESSION_PAUSED_CHANGED` broadcasts afterwards. A page restored from the
back/forward cache reads it again, because broadcasts sent while it was cached
were lost.

A read can fail: the background reports `ok: false`, the request is rejected,
the reply is missing or malformed, or no answer comes at all. A content script
that treated a failed startup read as an active session showed reminders on a
new page while the user had paused Surfaced. A restored page whose refresh
failed kept the state it had before it was cached, including a reminder from a
session paused in the meantime.

A restored page also brings back settings from before it was cached, and a
reminder that is already on screen. Both may be out of date by the time the
page is shown again.

## Decision

A content script tracks only while it has a **verified** active session: the
answer to a read, or a broadcast. A reply or broadcast counts only with a
boolean `paused` flag. An unverified state is not a pause. It is never stored,
the popup still shows the background's real state, and the next verified
state decides what the page does. The popup follows the same rule: it accepts
a session state only with a boolean `paused` flag, and shows its reminder
levels as active only while it shows a verified active session.

While the page may not track, no reminder is visible and the page sends no
positive depth. Scroll movement in that time never adds depth, so the moment
tracking resumes cannot show an overdue reminder. The page still remembers
which element scrolls, so tracking can resume there. The background's badge
guard stays as a second check.

### Reads

- **Startup.** The state is unverified until the first answer. A successful
  first read applies at once; no timer has to fire.
- **Timeout.** An attempt with no answer within 2 seconds counts as failed.
  Answers normally take milliseconds, and a background that has to start first
  well under a second. A browser message cannot be withdrawn, so a late reply
  is only ignored: it can neither replace a newer answer nor schedule another
  retry.
- **Failed reads.** A failure removes any reminder and clears the badge. It is
  retried after 100, 300 and 1000 ms, enough for a background that is still
  starting. A series has four attempts and lasts about 1.4 seconds when every
  attempt fails at once, and at most 9.4 seconds when every attempt times out.
  There is no polling, and scrolling never triggers a read.
- **After the last retry.** The page stays quiet. A broadcast recovers it at
  once, and a back/forward cache restore or the page becoming visible again
  starts another bounded series. A page with a verified state reads nothing on
  those events.
- **Ordering.** A broadcast, a restore, and every new series cancel the
  pending timeout or retry and invalidate replies still on their way, so a
  late answer cannot replace a newer one.

### Resuming tracking

Tracking resumes at one point only: when the session is verified and active,
the newest settings have been read, and the page is enabled, globally and for
its site. Until then the page ignores scrolling. At that point it takes up the
current scroll position in one of two ways:

- **Fresh cycle.** At startup, and after a pause, a pause and resume the page
  missed (a changed resume count), or a failed read. The decision is made when
  the cycle ends, and its reminder and badge go at once. The new baseline is
  the position when tracking resumes, not when the session answered, so
  movement while settings are still awaited is not charged either.
- **Kept cycle.** For a restored page whose last verified state was active and
  is unchanged.

The tracker then takes the final threshold and the current position, in that
order, and only the resulting state is published: one badge value, and at
most one change to the reminder. A badge, reminder or removal computed from an
old threshold or an old position never reaches the toolbar or the page.

### Restore from the back/forward cache

A restored page reads the session again and reloads its persistent settings.
The order of the two answers does not matter. Until tracking resumes:

- The cycle, earned depth and dismissed levels are kept.
- A reminder kept from before is hidden, not removed. An `!important` rule in
  its closed shadow tree hides it, which no page style can override. It is also
  inert, so it takes no pointer or focus, and its live region is off.
- A pause broadcast applies at once. A resume broadcast ends the cycle, and the
  fresh one still waits for the settings.

A storage change while the page is not tracking, such as after the restore's
own settings read but before the session answers, makes the page wait again,
for the read after the ADR-007 settle window. Further changes restart that
window, and a superseded read is ignored. A page that is tracking applies
changes after the settle window as before, without stopping.

For a kept cycle, the refreshed threshold is applied to the cycle as it stood
before the page was cached, as if the page had received the change then. The
movement during the wait follows as one observation (`tracker.resync()`,
ADR-005):

- Downward movement adds no depth.
- Upward movement lowers depth as it would while tracking. A return to the top
  resets the cycle, and a large jump away from the top keeps earned depth.
- Scrolling another element only makes it the new baseline; its offset is not
  charged.

In the other order, upward movement could cross below the old threshold, rearm
every level, and bring back a level dismissed under the new one.

If the final state shows the same level as the hidden reminder, that element is
shown again. Its entrance animation does not replay, and its live region comes
back two frames later, so it is not announced a second time. Otherwise the
hidden reminder is removed, and a reminder for a different final level is
created once. A confirmed pause, a missed pause and resume, a failed read, or
settings that now turn the page off remove it as well.

A settings read that fails during a restore keeps the last known settings, as
any failed refresh does. The page then resumes with them once its session is
verified, and the next storage change reloads them. Only a page that has never
read its settings stays off until a storage change.

## Rejected alternatives

- **Treat a failed read as active:** a paused user sees reminders again.
- **Treat a failed read as paused:** that confuses uncertainty with a user
  choice and would stay "paused" even after a resume the page cannot see.
- **Poll until a read succeeds:** steady background traffic from every tab for
  a rare failure.
- **Reset every restored page:** discards depth and dismissals on every Back
  and Forward, although the session usually did not change.
- **Keep a restored reminder visible until the answer:** a delayed answer
  leaves a reminder on screen during a pause.
- **Remove and recreate a restored reminder:** replays its entrance and
  announces it again after every ordinary Back and Forward.
- **Count movement made during the wait:** a delayed answer turns that
  movement into a reminder the moment tracking resumes.

## Consequences

- If the session state stays unreadable, pages stay quiet until a broadcast, a
  restore, or a visibility change brings a verified state. A missed reminder is
  preferred to one the user asked not to see.
- A restored page shows nothing new until its session and settings have both
  answered, normally within milliseconds; a settings change in that time adds
  the 500 ms settle window. A reminder that was on screen stays hidden for that
  time, even when nothing changed.
- Movement during that wait adds no depth, so a quick scroll right after Back
  is not counted.
- The read, timeout and retry helper is `createSessionStateReader` in
  `shared/session-pause.js`. The tracker owns `resync()` and all zone
  transitions. The content script decides when tracking may resume, and
  `resumeTracking()` is the only place where it does.
