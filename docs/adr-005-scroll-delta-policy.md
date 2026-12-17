# ADR-005: Scroll delta and cumulative depth policy

**Date:** 2026-07-15
**Status:** Accepted

## Context

Surfaced tracks signed, cumulative scroll depth rather than only the current
document position. Ordinary downward movement adds depth and upward movement
subtracts it. This works for long documents, custom scroll containers, and many
infinite feeds.

A single large position change is ambiguous. It can be intentional navigation
such as Home, End, an anchor, scripted focus, or dragging the scrollbar. It can
also be position churn caused by a virtual list recycling rows. Treating every
large delta as zero hides real user navigation, while applying an unbounded delta
can create a false reminder after one virtual-list rebase.

## Decision

The pure tracker in `shared/scroll-tracker.js` owns delta classification, zone
state, reminder rearming, and badge depth. The content script supplies the active
scroll target, its current `scrollTop`, and `window.innerHeight` as the common
screen unit.

The large-delta boundary is strictly more than two viewport heights:

- ordinary deltas, including exactly two viewport heights, are applied with
  their sign;
- a large positive delta contributes exactly two viewport heights at most;
- a large negative movement ending at or within half a viewport of the active
  target's beginning explicitly resets the cycle; the movement may be one
  observation or a monotonic sequence of upward observations, as produced by an
  animated Home/back-to-top action;
- a large negative delta ending farther from the beginning contributes zero,
  because it is treated as a likely virtual-list rebase.

The tracker measures a monotonic upward sequence from the position where its
first negative delta began. A positive delta ends that sequence. This makes the
decision independent of scroll-event sampling and the content script's throttle.

An explicit reset clears cumulative depth, the current and dismissed reminder
levels, any visible reminder, and the badge. A back-to-top reset retains the
active target and its new position as the baseline, so the first subsequent
downward movement counts. An SPA reset additionally clears the active target so
the next observation establishes a fresh baseline.

Switching from the document to a scrollable element, or between elements, never
charges the target's existing offset. The first observation of the new target is
only its baseline.

Returning below the first threshold always rearms all three reminder levels,
even if the last visible reminder was dismissed before the return.

A resync brings the tracker to a position reached while it was not observing,
such as while a restored page verifies its state (ADR-008). It is one
observation in which a positive delta contributes zero. Negative deltas and a
new target's baseline follow the same rules as during normal tracking.

### Accumulating screens across viewport heights

The tracker adds accepted signed movement in pixels to an open segment for the
height at which it was observed. On the first accepted nonzero movement at a
different height, it closes the previous segment by dividing its pixels by its
own height. It combines completed segments in screen units using Neumaier
compensated summation and includes the open segment with the same correction
when calculating depth. Zero and ignored deltas leave accumulated depth alone.
The tracker keeps a running sum, its correction and a single open segment.

`rawDelta`, `appliedDelta` and `totalDistance` are still measured in pixels.
`totalDistance` is an independent, nonnegative balance of accepted pixels.
After movement at mixed heights, dividing it by the current height can differ
from `scrolledScreens`, which drives zones, reminders and the badge.

When total screen depth reaches or falls below zero, the tracker clears the
whole screen accumulator. It also clears the accumulator after accepted upward
movement to exactly zero if the pixel balance has reached zero. This applies
to normal tracking and resync. For example, +350 px at height 350 and −350 px
at height 700 can otherwise leave half a screen at the beginning. An upward
return to a panel's beginning with a positive pixel balance keeps the depth
earned earlier, less the accepted movement. This short-return rule preserves
the current target and position and uses normal zone transitions. Large
negative-to-top movements still take the explicit reset path above.

Grouping movement in pixels preserves ordinary fixed-height boundaries.
Compensation reduces error when adding segments. JavaScript `Number` can still
round fractional pixel sums, segment divisions and threshold products. For
example, `2/350 + 354/700 + 513/1050` represents one screen mathematically,
but the rounded segment terms can leave the tracker one representable value
below 1. Zones compare with `>=`, and the badge rounds down with `Math.floor`.

### Reminder levels and the badge

Reminder levels and the badge both come from `scrolledScreens`, but they
answer different questions. Level `n` (1 to 3) applies when depth is at least
`n` times the threshold, compared exactly with `>=` and no tolerance. This
holds for any finite positive threshold, including fractions below one screen
(ADR-003). While a level applies, the badge value is `Math.floor` of depth, the
number of completed screens. Below the first threshold it is `0`. The content
script sends only changed values, and `0` or any value below 1 means an empty
badge.

So the badge is empty until both the threshold and one full screen are
reached. At a threshold of `0.5` and a 1000 px viewport, the first reminder
appears at 500 px with an empty badge. At 1000 px the second level replaces it
and the badge shows `1`. Returning to 999 px brings back the first level and
empties the badge; returning below 500 px also removes the reminder. A threshold
of `1.5` shows the first reminder and badge `1` together at 1500 px; at 1499 px
both are off, although one full screen has been scrolled.

The badge does not follow the reminder's visibility. Dismissing a reminder
leaves the badge value unchanged. Only a change in depth or threshold, a
reset, a pause or an unverified session (ADR-008) changes it.

## Consequences

- Home, back-to-top controls, and scrollbar drags to the beginning reliably end
  the current cycle and clear stale UI.
- End, anchors, focus-driven jumps, scripted navigation, and downward scrollbar
  drags are no longer invisible, but one event cannot contribute more than two
  screens.
- A large virtual-list rebase away from the beginning cannot erase accumulated
  depth; a positive position jump is bounded rather than trusted in full.
- A single End action may not immediately reach the user's configured threshold,
  especially at the default of seven screens. This is intentional: the tracker
  records the navigation without treating an ambiguous absolute jump as fully
  equivalent to reading every skipped screen.
- A virtual list that itself jumps to the beginning is indistinguishable from an
  intentional back-to-top action. The explicit product rule for an active target
  ending near its beginning takes precedence in that case.
- Resizing at a stationary position preserves earned depth. If layout reflow
  or scroll anchoring changes the observed scroll position, that movement still
  follows the same delta rules as other movement. The observation uses its
  current `window.innerHeight`, including for custom scroll containers.
