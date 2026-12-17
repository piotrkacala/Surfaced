"use strict";

const assert = require("node:assert/strict");
const { describe, test } = require("node:test");
const {
  DEFAULT_LARGE_DELTA_SCREENS,
  createTrailingThrottle,
  createTracker,
  zoneForScreens,
} = require("../shared/scroll-tracker.js");

const VIEWPORT = 100;
const WINDOW = "document";
const ELEMENT = "feed";

function createTestTracker(options = {}) {
  return createTracker({ threshold: 1, viewportHeight: VIEWPORT, ...options });
}

function observe(tracker, scrollTop, target = WINDOW, viewportHeight = VIEWPORT) {
  return tracker.observe({ target, scrollTop, viewportHeight });
}

describe("zone calculation", () => {
  test("maps net depth to the three threshold levels", () => {
    assert.equal(zoneForScreens(0.99, 1, [1, 2, 3]), -1);
    assert.equal(zoneForScreens(1, 1, [1, 2, 3]), 0);
    assert.equal(zoneForScreens(2, 1, [1, 2, 3]), 1);
    assert.equal(zoneForScreens(3, 1, [1, 2, 3]), 2);
  });
});

describe("ordinary scrolling and active targets", () => {
  test("tracks ordinary window scroll and updates the badge past threshold", () => {
    const tracker = createTestTracker({ threshold: 2 });
    observe(tracker, 0);
    assert.equal(observe(tracker, 100).badgeValue, 0);

    const result = observe(tracker, 200);
    assert.equal(result.totalDistance, 200);
    assert.equal(result.zoneIndex, 0);
    assert.equal(result.notificationAction, "show");
    assert.equal(result.badgeValue, 2);
  });

  test("tracks a large scrollable element without charging its initial offset", () => {
    const tracker = createTestTracker();
    observe(tracker, 400, ELEMENT);
    const result = observe(tracker, 500, ELEMENT);

    assert.equal(result.totalDistance, 100);
    assert.equal(result.zoneIndex, 0);
    assert.equal(result.badgeValue, 1);
  });
});

describe("large delta contract", () => {
  test("Home/back-to-top explicitly resets an armed window cycle", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 100);
    observe(tracker, 200);
    const beforeReset = observe(tracker, 300);
    assert.equal(beforeReset.zoneIndex, 2);

    const reset = observe(tracker, 0);
    assert.equal(reset.reason, "large-negative-to-top-reset");
    assert.equal(reset.reset, true);
    assert.equal(reset.totalDistance, 0);
    assert.equal(reset.zoneIndex, -1);
    assert.equal(reset.notificationVisible, false);
    assert.equal(reset.dismissedZoneIndex, -1);
    assert.equal(reset.badgeValue, 0);

    const rearmed = observe(tracker, 100);
    assert.equal(rearmed.notificationAction, "show");
    assert.equal(rearmed.badgeValue, 1);
  });

  test("a large upward jump ending within half a viewport of the start resets", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 100);
    observe(tracker, 200);
    observe(tracker, 300);

    const reset = observe(tracker, 40);
    assert.equal(reset.reason, "large-negative-to-top-reset");
    assert.equal(reset.scrollTop, 40);
    assert.equal(reset.totalDistance, 0);
    assert.equal(reset.badgeValue, 0);
  });

  test("an animated Home sequence resets when its sampled upward run reaches the top", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    const jumped = observe(tracker, 5000);
    assert.equal(jumped.totalDistance, 200);

    observe(tracker, 3500);
    observe(tracker, 1900);
    observe(tracker, 180);
    const reset = observe(tracker, 0);

    assert.equal(reset.reason, "large-negative-to-top-reset");
    assert.equal(reset.reset, true);
    assert.equal(reset.totalDistance, 0);
    assert.equal(reset.notificationVisible, false);
    assert.equal(reset.badgeValue, 0);
  });

  test("back-to-top resets a scrollable element using that target's scrollTop", () => {
    const tracker = createTestTracker();
    observe(tracker, 300, ELEMENT);
    observe(tracker, 400, ELEMENT);
    observe(tracker, 500, ELEMENT);
    observe(tracker, 600, ELEMENT);

    const reset = observe(tracker, 0, ELEMENT);
    assert.equal(reset.reason, "large-negative-to-top-reset");
    assert.equal(reset.totalDistance, 0);
    assert.equal(reset.badgeValue, 0);
  });

  test("End contributes a bounded positive amount instead of disappearing", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);

    const result = observe(tracker, 5000);
    assert.equal(result.reason, "large-positive-capped");
    assert.equal(result.rawDelta, 5000);
    assert.equal(result.appliedDelta, VIEWPORT * DEFAULT_LARGE_DELTA_SCREENS);
    assert.equal(result.totalDistance, 200);
    assert.equal(result.zoneIndex, 1);
    assert.equal(result.badgeValue, 2);
  });

  test("an anchor or programmatic downward jump uses the same bounded contribution", () => {
    const tracker = createTestTracker({ threshold: 2 });
    observe(tracker, 100);

    const result = observe(tracker, 1600);
    assert.equal(result.reason, "large-positive-capped");
    assert.equal(result.appliedDelta, 200);
    assert.equal(result.zoneIndex, 0);
  });

  test("dragging the scrollbar down contributes and dragging it to the top resets", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);

    const down = observe(tracker, 1200);
    assert.equal(down.appliedDelta, 200);
    assert.equal(down.badgeValue, 2);

    const up = observe(tracker, 0);
    assert.equal(up.reason, "large-negative-to-top-reset");
    assert.equal(up.badgeValue, 0);
  });

  test("a virtual-list rebase away from the top cannot erase accumulated depth", () => {
    const tracker = createTestTracker();
    observe(tracker, 1000, ELEMENT);
    observe(tracker, 1100, ELEMENT);
    observe(tracker, 1200, ELEMENT);

    const rebased = observe(tracker, 700, ELEMENT);
    assert.equal(rebased.reason, "large-negative-away-from-top-ignored");
    assert.equal(rebased.appliedDelta, 0);
    assert.equal(rebased.totalDistance, 200);
    assert.equal(rebased.reset, false);

    const positiveRecycle = observe(tracker, 1400, ELEMENT);
    assert.equal(positiveRecycle.reason, "large-positive-capped");
    assert.equal(positiveRecycle.appliedDelta, 200);
    assert.equal(positiveRecycle.totalDistance, 400);
  });
});

describe("reminder cycle, reset, and badge state", () => {
  test("dismissing the current level still allows the next level to appear", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    assert.equal(observe(tracker, 100).notificationAction, "show");

    tracker.dismiss();
    assert.equal(tracker.snapshot().notificationVisible, false);

    const deeper = observe(tracker, 200);
    assert.equal(deeper.currentZoneIndex, 1);
    assert.equal(deeper.notificationAction, "show");
  });

  test("a threshold change replaces a visible reminder in either direction", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 100);
    observe(tracker, 200);
    const deep = observe(tracker, 300);
    assert.equal(deep.currentZoneIndex, 2);

    const shallower = tracker.setThreshold(2);
    assert.equal(shallower.zoneIndex, 0);
    assert.equal(shallower.currentZoneIndex, 0);
    assert.equal(shallower.notificationAction, "replace");
    assert.equal(shallower.notificationVisible, true);

    const deeper = tracker.setThreshold(1);
    assert.equal(deeper.zoneIndex, 2);
    assert.equal(deeper.currentZoneIndex, 2);
    assert.equal(deeper.notificationAction, "replace");
  });

  test("a threshold change hides a visible reminder when its target level was dismissed", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 100);
    tracker.dismiss();
    observe(tracker, 200);
    assert.equal(tracker.snapshot().currentZoneIndex, 1);

    const hidden = tracker.setThreshold(2);
    assert.equal(hidden.zoneIndex, 0);
    assert.equal(hidden.currentZoneIndex, 0);
    assert.equal(hidden.dismissedZoneIndex, 0);
    assert.equal(hidden.notificationAction, "hide");
    assert.equal(hidden.notificationVisible, false);
  });

  test("moving to a shallower threshold clamps dismissal and rearms deeper levels", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 100);
    observe(tracker, 200);
    observe(tracker, 300);
    tracker.dismiss();
    assert.equal(tracker.snapshot().dismissedZoneIndex, 2);

    const changed = tracker.setThreshold(3);
    assert.equal(changed.zoneIndex, 0);
    assert.equal(changed.dismissedZoneIndex, 0);
    assert.equal(changed.notificationAction, "none");

    assert.equal(observe(tracker, 400).notificationAction, "none");
    const rearmed = observe(tracker, 600);
    assert.equal(rearmed.zoneIndex, 1);
    assert.equal(rearmed.notificationAction, "show");
  });

  test("reapplying the same threshold keeps a dismissed level dismissed for the cycle", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    assert.equal(observe(tracker, 110).notificationAction, "show");
    assert.equal(observe(tracker, 220).notificationAction, "replace");
    tracker.dismiss();
    const shallower = observe(tracker, 130);
    assert.equal(shallower.notificationAction, "none");
    assert.equal(shallower.dismissedZoneIndex, 1);

    const reapplied = tracker.setThreshold(1);
    assert.equal(reapplied.dismissedZoneIndex, 1);
    assert.equal(reapplied.notificationAction, "none");
    assert.equal(reapplied.zoneIndex, 0);
    assert.equal(reapplied.badgeValue, 1);
    assert.equal(reapplied.reason, "threshold-unchanged");

    const revisited = observe(tracker, 220);
    assert.equal(revisited.zoneIndex, 1);
    assert.equal(revisited.notificationAction, "none");
    assert.equal(revisited.notificationVisible, false);
    assert.equal(revisited.dismissedZoneIndex, 1);
    assert.equal(revisited.badgeValue, 2);

    const deeper = observe(tracker, 320);
    assert.equal(deeper.zoneIndex, 2);
    assert.equal(deeper.currentZoneIndex, 2);
    assert.equal(deeper.notificationAction, "show");
    assert.equal(deeper.badgeValue, 3);
  });

  test("reapplying the same threshold at shallower levels keeps the deepest dismissal", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 110);
    observe(tracker, 220);
    tracker.dismiss();
    assert.equal(observe(tracker, 320).notificationAction, "show");
    tracker.dismiss();
    assert.equal(tracker.snapshot().dismissedZoneIndex, 2);

    for (const position of [220, 130]) {
      observe(tracker, position);
      const reapplied = tracker.setThreshold(1);
      assert.equal(reapplied.notificationAction, "none");
      assert.equal(reapplied.dismissedZoneIndex, 2);
    }

    for (const position of [220, 320]) {
      const revisited = observe(tracker, position);
      assert.equal(revisited.notificationAction, "none");
      assert.equal(revisited.notificationVisible, false);
      assert.equal(revisited.dismissedZoneIndex, 2);
    }
  });

  test("repeated identical or invalid threshold values never lower the dismissed level", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 110);
    observe(tracker, 220);
    tracker.dismiss();
    observe(tracker, 130);

    // Invalid values keep the current threshold, as before.
    for (const value of [1, 1.0, 1, Number.NaN, 0, -1, Infinity, "1", undefined]) {
      const reapplied = tracker.setThreshold(value);
      assert.equal(reapplied.dismissedZoneIndex, 1, `value ${String(value)}`);
      assert.equal(reapplied.notificationAction, "none");
      assert.equal(reapplied.zoneIndex, 0);
      assert.equal(reapplied.reason, "threshold-unchanged");
    }

    assert.equal(observe(tracker, 220).notificationAction, "none");
    assert.equal(observe(tracker, 320).notificationAction, "show");
  });

  test("reapplying a fractional threshold keeps a dismissed level dismissed", () => {
    // 1.1 has no exact binary form; the reapplied value must still compare equal.
    const tracker = createTestTracker({ threshold: 1.1 });
    observe(tracker, 0);
    assert.equal(observe(tracker, 100).notificationAction, "none");
    assert.equal(observe(tracker, 120).notificationAction, "show");
    assert.equal(observe(tracker, 230).notificationAction, "replace");
    tracker.dismiss();
    observe(tracker, 150);

    for (let index = 0; index < 3; index += 1) {
      const reapplied = tracker.setThreshold(1.1);
      assert.equal(reapplied.dismissedZoneIndex, 1);
      assert.equal(reapplied.reason, "threshold-unchanged");
    }

    assert.equal(observe(tracker, 230).notificationAction, "none");
    const deeper = observe(tracker, 340);
    assert.equal(deeper.currentZoneIndex, 2);
    assert.equal(deeper.notificationAction, "show");
  });

  test("returning below the first threshold still starts a new cycle after a reapplied threshold", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 110);
    observe(tracker, 220);
    tracker.dismiss();
    observe(tracker, 130);
    tracker.setThreshold(1);

    const surfaced = observe(tracker, 50);
    assert.equal(surfaced.zoneIndex, -1);
    assert.equal(surfaced.dismissedZoneIndex, -1);
    assert.equal(surfaced.badgeValue, 0);
    assert.equal(tracker.setThreshold(1).dismissedZoneIndex, -1);

    const shallow = observe(tracker, 110);
    assert.equal(shallow.currentZoneIndex, 0);
    assert.equal(shallow.notificationAction, "show");
    const mid = observe(tracker, 220);
    assert.equal(mid.currentZoneIndex, 1);
    assert.equal(mid.notificationAction, "replace");
  });

  test("a genuinely different threshold still recalculates and clamps a dismissed level", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 110);
    observe(tracker, 220);
    tracker.dismiss();
    observe(tracker, 130);

    const changed = tracker.setThreshold(1.2);
    assert.equal(changed.reason, "threshold-changed");
    assert.equal(changed.zoneIndex, 0);
    assert.equal(changed.dismissedZoneIndex, 0);
    assert.equal(changed.notificationAction, "none");

    assert.equal(observe(tracker, 230).notificationAction, "none");
    const rearmed = observe(tracker, 250);
    assert.equal(rearmed.zoneIndex, 1);
    assert.equal(rearmed.notificationAction, "show");

    // Applying the new value again is not another change.
    tracker.dismiss();
    observe(tracker, 130);
    const repeated = tracker.setThreshold(1.2);
    assert.equal(repeated.dismissedZoneIndex, 1);
    assert.equal(observe(tracker, 250).notificationAction, "none");
    assert.equal(repeated.reason, "threshold-unchanged");

    // Back to the original value is a change again, and clamps again.
    observe(tracker, 130);
    const restored = tracker.setThreshold(1);
    assert.equal(restored.reason, "threshold-changed");
    assert.equal(restored.zoneIndex, 0);
    assert.equal(restored.dismissedZoneIndex, 0);
    assert.equal(restored.notificationAction, "none");
    assert.equal(observe(tracker, 220).notificationAction, "show");
  });

  test("reapplying the same threshold leaves a visible reminder in place", () => {
    for (const [positions, dismissAt, zone] of [
      [[110], [], 0],
      [[110, 220], [], 1],
      [[110, 220, 320], [], 2],
      [[110, 220], [110], 1],
    ]) {
      const tracker = createTestTracker();
      observe(tracker, 0);
      for (const position of positions) {
        observe(tracker, position);
        if (dismissAt.includes(position)) {
          tracker.dismiss();
        }
      }
      assert.equal(tracker.snapshot().notificationVisible, true);

      for (let index = 0; index < 2; index += 1) {
        const reapplied = tracker.setThreshold(1);
        assert.equal(reapplied.notificationAction, "none");
        assert.equal(reapplied.notificationVisible, true);
        assert.equal(reapplied.currentZoneIndex, zone);
        assert.equal(reapplied.badgeValue, zone + 1);
      }
    }
  });

  test("returning below threshold rearms a dismissed shallow reminder", () => {
    const tracker = createTestTracker({ threshold: 2 });
    observe(tracker, 0);
    observe(tracker, 100);
    assert.equal(observe(tracker, 200).notificationAction, "show");
    tracker.dismiss();

    const surfaced = observe(tracker, 100);
    assert.equal(surfaced.zoneIndex, -1);
    assert.equal(surfaced.dismissedZoneIndex, -1);
    assert.equal(surfaced.badgeValue, 0);

    assert.equal(observe(tracker, 200).notificationAction, "show");
  });

  test("all three levels can arm again after returning below threshold", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);

    for (const position of [100, 200, 300]) {
      const entered = observe(tracker, position);
      assert.equal(entered.notificationAction, "show");
      tracker.dismiss();
    }

    observe(tracker, 200);
    observe(tracker, 100);
    const surfaced = observe(tracker, 0);
    assert.equal(surfaced.dismissedZoneIndex, -1);
    assert.equal(surfaced.badgeValue, 0);

    for (const position of [100, 200, 300]) {
      const entered = observe(tracker, position);
      assert.equal(entered.notificationAction, "show");
      tracker.dismiss();
    }
  });

  test("SPA reset clears depth, reminder state, badge, and target baseline", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 100);
    tracker.dismiss();
    observe(tracker, 200);

    const reset = tracker.reset("spa-navigation");
    assert.equal(reset.reason, "spa-navigation");
    assert.equal(reset.totalDistance, 0);
    assert.equal(reset.currentZoneIndex, -1);
    assert.equal(reset.dismissedZoneIndex, -1);
    assert.equal(reset.notificationVisible, false);
    assert.equal(reset.badgeValue, 0);

    assert.equal(observe(tracker, 900).reason, "target-changed");
    assert.equal(observe(tracker, 1000).notificationAction, "show");
  });

  test("badge updates at threshold and clears after an ordinary return below it", () => {
    const tracker = createTestTracker({ threshold: 2 });
    observe(tracker, 0);
    observe(tracker, 100);
    assert.equal(observe(tracker, 200).badgeValue, 2);
    assert.equal(observe(tracker, 100).badgeValue, 0);
  });

  test("resume rebases at the current target without emitting overdue reminders", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 100);
    tracker.dismiss();

    const resumed = tracker.rebase({
      target: WINDOW,
      scrollTop: 900,
      viewportHeight: VIEWPORT,
    }, "session-resume");

    assert.equal(resumed.totalDistance, 0);
    assert.equal(resumed.notificationAction, "none");
    assert.equal(resumed.badgeValue, 0);
    assert.equal(observe(tracker, 950).notificationAction, "none");
    assert.equal(observe(tracker, 1000).notificationAction, "show");

    tracker.rebase({ target: WINDOW, scrollTop: 1000, viewportHeight: VIEWPORT }, "session-resume");
    const switchedTarget = observe(tracker, 700, ELEMENT);
    assert.equal(switchedTarget.reason, "target-changed");
    assert.equal(switchedTarget.totalDistance, 0);
    assert.equal(observe(tracker, 800, ELEMENT).notificationAction, "show");
  });

  test("a pending trailing event cannot charge its old position after pause and quick resume", async () => {
    const tracker = createTestTracker();
    const throttled = createTrailingThrottle((position) => observe(tracker, position), 30);

    throttled(0);
    throttled(200);
    throttled.cancel(); // pause cancels the pre-pause trailing position

    tracker.rebase({
      target: WINDOW,
      scrollTop: 200,
      viewportHeight: VIEWPORT,
    }, "session-resume");

    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.equal(tracker.snapshot().totalDistance, 0);
    assert.equal(tracker.snapshot().notificationVisible, false);

    throttled(250);
    assert.equal(tracker.snapshot().totalDistance, 50);
    assert.equal(tracker.snapshot().notificationVisible, false);
  });
});

describe("resync after a gap in observation", () => {
  function resync(tracker, scrollTop, target = WINDOW) {
    return tracker.resync({ target, scrollTop, viewportHeight: VIEWPORT });
  }

  test("downward movement adds no depth and keeps the visible reminder", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    assert.equal(observe(tracker, 125).notificationAction, "show");

    const result = resync(tracker, 250);
    assert.equal(result.reason, "resync-downward-ignored");
    assert.equal(result.totalDistance, 125);
    assert.equal(result.notificationAction, "none");
    assert.equal(result.notificationVisible, true);
    assert.equal(result.badgeValue, 1);

    // Later movement counts from the resynchronized position.
    assert.equal(observe(tracker, 300).totalDistance, 175);
    const deeper = observe(tracker, 350);
    assert.equal(deeper.totalDistance, 225);
    assert.equal(deeper.notificationAction, "replace");
  });

  test("a dismissed level stays dismissed across a resync", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 115);
    observe(tracker, 230);
    tracker.dismiss();

    assert.equal(resync(tracker, 600).dismissedZoneIndex, 1);
    assert.equal(observe(tracker, 620).notificationAction, "none", "level 2 stays dismissed");
    assert.equal(observe(tracker, 700).notificationAction, "show", "level 3 still appears");
  });

  test("upward movement subtracts depth as observe() does", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 150);

    const result = resync(tracker, 60);
    assert.equal(result.appliedDelta, -90);
    assert.equal(result.totalDistance, 60);
    assert.equal(result.notificationAction, "hide");
    assert.equal(result.dismissedZoneIndex, -1, "below the first threshold the cycle rearms");
  });

  test("a return to the top resets the cycle as in ADR-005", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 150);
    observe(tracker, 300);

    const result = resync(tracker, 10);
    assert.equal(result.reason, "large-negative-to-top-reset");
    assert.equal(result.totalDistance, 0);
    assert.equal(result.notificationAction, "hide");
  });

  test("a large upward jump away from the top keeps earned depth", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    for (const position of [150, 300, 450, 500]) {
      observe(tracker, position);
    }

    const result = resync(tracker, 250);
    assert.equal(result.reason, "large-negative-away-from-top-ignored");
    assert.equal(result.totalDistance, 500);
  });

  // A restored page applies its refreshed threshold to the cycle as it stood
  // before the page was cached, then the movement since, and publishes only
  // the final state.
  test("a new threshold, then the movement since, reaches the final level directly", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    for (const position of [100, 200, 250]) {
      observe(tracker, position);
    }
    assert.equal(tracker.snapshot().currentZoneIndex, 1);

    tracker.setThreshold(0.5);
    const result = resync(tracker, 125);
    assert.equal(result.notificationVisible, true);
    assert.equal(result.currentZoneIndex, 1, "1.25 screens at 0.5 is level 2 again");
    assert.equal(result.badgeValue, 1);
  });

  test("movement after a lowered threshold keeps a level dismissed under it", () => {
    const tracker = createTestTracker({ threshold: 2 });
    observe(tracker, 0);
    for (const position of [100, 200, 250]) {
      observe(tracker, position);
    }
    tracker.dismiss();
    assert.equal(tracker.snapshot().dismissedZoneIndex, 0);

    tracker.setThreshold(1);
    const result = resync(tracker, 170);
    // In the other order, the movement would cross below the old threshold
    // of 2, rearm every level, and bring the dismissed level 1 back.
    assert.equal(result.notificationVisible, false);
    assert.equal(result.dismissedZoneIndex, 0);
  });

  test("another target becomes the baseline without charging its offset", () => {
    const tracker = createTestTracker();
    observe(tracker, 0);
    observe(tracker, 150);

    const result = resync(tracker, 900, ELEMENT);
    assert.equal(result.reason, "target-changed");
    assert.equal(result.totalDistance, 150);
    assert.equal(observe(tracker, 1000, ELEMENT).totalDistance, 250);
  });
});

describe("depth across viewport heights", () => {
  function at(tracker, scrollTop, viewportHeight, target = WINDOW) {
    return tracker.observe({ target, scrollTop, viewportHeight });
  }

  test("keeps four screens on resize and adds new movement at the new height", () => {
    const tracker = createTracker();
    for (let position = 0; position <= 2800; position += 700) {
      at(tracker, position, 700);
    }

    assert.equal(at(tracker, 2800, 350).scrolledScreens, 4);
    const firstPixel = at(tracker, 2801, 350);
    assert.equal(firstPixel.scrolledScreens, 4 + 1 / 350);
    assert.equal(firstPixel.notificationAction, "none");
    assert.equal(firstPixel.notificationVisible, false);
    assert.equal(firstPixel.badgeValue, 0);

    const five = at(tracker, 3150, 350);
    assert.equal(five.scrolledScreens, 5);
    assert.equal(five.totalDistance, 3150);
    const restored = at(tracker, 3150, 700);
    assert.equal(restored.scrolledScreens, 5);
    assert.equal(restored.totalDistance / 700, 4.5);
    assert.equal(tracker.snapshot().scrolledScreens, 5);
  });

  test("1000 alternating stationary observations keep depth, badge and reminder state", () => {
    const tracker = createTracker({ threshold: 1 });
    at(tracker, 0, 700);
    at(tracker, 700, 700);
    at(tracker, 875, 350);
    const before = tracker.snapshot();
    assert.equal(before.scrolledScreens, 1.5);
    assert.equal(before.badgeValue, 1);
    assert.equal(before.notificationVisible, true);

    for (let step = 0; step < 1000; step += 1) {
      const resized = at(tracker, 875, step % 2 === 0 ? 1050 : 350);
      assert.deepEqual(resized, {
        ...before, rawDelta: 0, appliedDelta: 0, reason: "ordinary-delta",
        reset: false, notificationAction: "none",
      });
    }
  });

  test("resize keeps each level below threshold, visible, or dismissed until movement", () => {
    const tracker = createTracker({ threshold: 1 });
    at(tracker, 0, 400);
    for (const level of [1, 2, 3]) {
      const boundary = 400 * level;
      const below = at(tracker, boundary - 1, 400);
      const resized = at(tracker, boundary - 1, 200);
      assert.equal(resized.scrolledScreens, below.scrolledScreens);
      assert.equal(resized.zoneIndex, level - 2);
      assert.equal(resized.badgeValue, level - 1);
      assert.equal(resized.notificationAction, "none");

      assert.equal(at(tracker, boundary, 400).notificationAction, "show");
      const visible = at(tracker, boundary, 800);
      assert.equal(visible.notificationAction, "none");
      assert.equal(visible.notificationVisible, true);
      assert.equal(visible.currentZoneIndex, level - 1);
      assert.equal(visible.badgeValue, level);

      tracker.dismiss();
      const dismissed = at(tracker, boundary, 200);
      assert.equal(dismissed.notificationAction, "none");
      assert.equal(dismissed.notificationVisible, false);
      assert.equal(dismissed.dismissedZoneIndex, level - 1);
      assert.equal(dismissed.badgeValue, level);
    }

    at(tracker, 400, 400);
    assert.equal(at(tracker, 399, 400).dismissedZoneIndex, -1);
    for (const position of [400, 800, 1200]) {
      assert.equal(at(tracker, position, 400).notificationAction, "show");
      tracker.dismiss();
    }
  });

  test("short mixed-height trips clear at exact top without losing the target or rearming early", () => {
    for (const threshold of [7, 0.5]) {
      const tracker = createTracker({ threshold });
      at(tracker, 0, 350);
      for (let trip = 0; trip < 14; trip += 1) {
        const down = at(tracker, 350, 350);
        assert.equal(down.appliedDelta, 350);
        assert.equal(down.scrolledScreens, 1);
        assert.equal(down.notificationAction, threshold === 0.5 ? "show" : "none");
        const top = at(tracker, 0, 700);
        assert.equal(top.rawDelta, -350);
        assert.equal(top.appliedDelta, -350);
        assert.equal(top.reason, "ordinary-delta");
        assert.equal(top.reset, false);
        assert.equal(top.hasActiveTarget, true);
        assert.equal(top.scrollTop, 0);
        assert.equal(top.totalDistance, 0);
        assert.equal(top.scrolledScreens, 0);
        assert.equal(top.badgeValue, 0);
        assert.equal(top.notificationVisible, false);
        assert.equal(top.notificationAction, threshold === 0.5 ? "hide" : "none");
      }
    }
  });

  test("upward resync applies the same exact-top guard and normal zone transition", () => {
    const tracker = createTracker({ threshold: 0.5 });
    at(tracker, 0, 350);
    assert.equal(at(tracker, 350, 350).badgeValue, 1);
    const top = tracker.resync({ target: WINDOW, scrollTop: 0, viewportHeight: 700 });
    assert.equal(top.scrolledScreens, 0);
    assert.equal(top.totalDistance, 0);
    assert.equal(top.appliedDelta, -350);
    assert.equal(top.notificationAction, "hide");
    assert.equal(top.reason, "ordinary-delta");
    assert.equal(top.reset, false);
    assert.equal(top.badgeValue, 0);
    assert.equal(at(tracker, 175, 350).notificationAction, "show");
  });

  test("keeps mixed-height residual depth at a nonzero offset or a stationary new target", () => {
    const tracker = createTracker({ threshold: 0.5 });
    at(tracker, 1750, 350);
    at(tracker, 2100, 350);
    const back = at(tracker, 1750, 700);
    assert.equal(back.totalDistance, 0);
    assert.equal(back.scrolledScreens, 0.5);
    assert.equal(back.notificationAction, "replace");
    const switched = at(tracker, 0, 350, ELEMENT);
    assert.equal(switched.reason, "target-changed");
    assert.equal(switched.scrolledScreens, 0.5);
    assert.equal(at(tracker, 0, 700, ELEMENT).scrolledScreens, 0.5);
  });

  test("a short return to the start of a new panel preserves document depth", () => {
    const tracker = createTracker();
    for (let position = 0; position <= 5600; position += 700) {
      at(tracker, position, 700);
    }
    const panel = at(tracker, 50, 350, ELEMENT);
    assert.equal(panel.reason, "target-changed");
    assert.equal(panel.appliedDelta, 0);
    assert.equal(panel.scrolledScreens, 8);

    const top = at(tracker, 0, 700, ELEMENT);
    assert.equal(top.appliedDelta, -50);
    assert.equal(top.totalDistance, 5550);
    assert.equal(top.scrolledScreens, 5550 / 700);
    assert.equal(top.badgeValue, 7);
    assert.equal(top.notificationVisible, true);
    assert.equal(top.notificationAction, "none");
  });

  test("keeps the strict jump boundary and upward run through resize and virtual-list rebase", () => {
    const tracker = createTracker({ threshold: 0.5 });
    at(tracker, 0, 700);
    assert.equal(at(tracker, 1400, 700).reason, "ordinary-delta");
    const capped = at(tracker, 2101, 350);
    assert.equal(capped.reason, "large-positive-capped");
    assert.equal(capped.appliedDelta, 700);
    assert.equal(capped.scrolledScreens, 4);

    const ignored = at(tracker, 1400, 300);
    assert.equal(ignored.reason, "large-negative-away-from-top-ignored");
    assert.equal(ignored.appliedDelta, 0);
    assert.equal(ignored.scrolledScreens, 4);
    const boundary = at(tracker, 700, 350);
    assert.equal(boundary.reason, "ordinary-delta");
    assert.equal(boundary.appliedDelta, -700);
    assert.equal(boundary.scrolledScreens, 2);

    assert.equal(at(tracker, 700, 700).scrolledScreens, 2);
    assert.equal(at(tracker, 500, 700).reason, "ordinary-delta");
    const home = at(tracker, 0, 350);
    assert.equal(home.reason, "large-negative-to-top-reset");
    assert.equal(home.appliedDelta, 0);
    assert.equal(home.reset, true);
    assert.equal(home.notificationAction, "hide");
    assert.equal(home.scrolledScreens, 0);
    assert.equal(at(tracker, 175, 350).scrolledScreens, 0.5);
  });

  test("clamps net screen depth at zero independently of the pixel diagnostic", () => {
    const tracker = createTracker({ threshold: 0.5 });
    at(tracker, 1750, 700);
    at(tracker, 2450, 700);
    const surfaced = at(tracker, 2050, 350);
    assert.equal(surfaced.totalDistance, 300);
    assert.equal(surfaced.scrolledScreens, 0);
    assert.equal(surfaced.notificationAction, "hide");
    const down = at(tracker, 2225, 350);
    assert.equal(down.totalDistance, 475);
    assert.equal(down.scrolledScreens, 0.5);
    assert.equal(down.notificationAction, "show");
  });

  test("session resume and SPA reset clear closed and open segments", () => {
    const tracker = createTracker({ threshold: 0.5 });
    for (const reason of ["session-resume", "spa-navigation"]) {
      at(tracker, 0, 350);
      at(tracker, 2, 350);
      at(tracker, 524, 700);
      at(tracker, 785, 1050);
      assert.equal(tracker.snapshot().scrolledScreens, 1);

      const reset = reason === "session-resume"
        ? tracker.rebase({ target: WINDOW, scrollTop: 900, viewportHeight: 700 }, reason)
        : tracker.reset(reason);
      assert.equal(reset.scrolledScreens, 0);
      assert.equal(reset.totalDistance, 0);
      assert.equal(reset.badgeValue, 0);
      assert.equal(reset.notificationAction, "hide");
      assert.equal(reset.hasActiveTarget, reason === "session-resume");
      assert.equal(at(tracker, 900, 700).scrolledScreens, 0);
      assert.equal(at(tracker, 1250, 700).scrolledScreens, 0.5);
      tracker.reset();
    }
  });

  test("BFCache resync keeps stationary and ignored downward depth, then subtracts upward depth", () => {
    const tracker = createTracker({ threshold: 1 });
    at(tracker, 0, 700);
    at(tracker, 1400, 700);
    tracker.dismiss();
    assert.equal(tracker.setThreshold(1).dismissedZoneIndex, 1);
    for (const [position, reason] of [[1400, "ordinary-delta"], [1750, "resync-downward-ignored"]]) {
      const restored = tracker.resync({ target: WINDOW, scrollTop: position, viewportHeight: 350 });
      assert.equal(restored.reason, reason);
      assert.equal(restored.appliedDelta, 0);
      assert.equal(restored.scrolledScreens, 2);
      assert.equal(restored.badgeValue, 2);
      assert.equal(restored.dismissedZoneIndex, 1);
      assert.equal(restored.notificationAction, "none");
    }
    const up = tracker.resync({ target: WINDOW, scrollTop: 1225, viewportHeight: 350 });
    assert.equal(up.appliedDelta, -525);
    assert.equal(up.scrolledScreens, 0.5);
    assert.equal(up.dismissedZoneIndex, -1);
    assert.equal(up.badgeValue, 0);
    assert.equal(at(tracker, 1400, 350).notificationAction, "show");
  });
});

describe("screen accumulation precision", () => {
  test("2450 one-pixel observations reach exactly seven screens", () => {
    const tracker = createTracker();
    let result = observe(tracker, 0, WINDOW, 350);
    for (let position = 1; position < 2450; position += 1) {
      result = observe(tracker, position, WINDOW, 350);
    }
    assert.equal(result.zoneIndex, -1);
    assert.equal(result.badgeValue, 0);
    const seven = observe(tracker, 2450, WINDOW, 350);
    assert.equal(seven.scrolledScreens, 7);
    assert.equal(seven.notificationAction, "show");
    assert.equal(seven.badgeValue, 7);
  });

  test("quarter-pixel steps honor fractional thresholds and Number boundary comparisons", () => {
    for (const [threshold, firstBoundary] of [[0.5, 175], [1.1, 385], [5.5, 1925]]) {
      const tracker = createTracker({ threshold });
      observe(tracker, 0, WINDOW, 350);
      for (let position = 0.25; position <= firstBoundary * 3 + 0.25; position += 0.25) {
        const result = observe(tracker, position, WINDOW, 350);
        const expectedDepth = position / 350;
        const expectedZone = [1, 2, 3].filter((level) => expectedDepth >= level * threshold).length - 1;
        assert.equal(result.scrolledScreens, expectedDepth);
        assert.equal(result.zoneIndex, expectedZone);
        assert.equal(result.badgeValue, expectedZone >= 0 ? Math.floor(expectedDepth) : 0);
      }
    }
  });

  test("compensates the open segment at a mixed-height threshold boundary", () => {
    const tracker = createTracker({ threshold: 1 });
    observe(tracker, 0, WINDOW, 350);
    observe(tracker, 2, WINDOW, 350);
    observe(tracker, 524, WINDOW, 700);
    const boundary = observe(tracker, 785, WINDOW, 1050);
    assert.equal(boundary.scrolledScreens, 1);
    assert.equal(boundary.notificationAction, "show");
    assert.equal(boundary.badgeValue, 1);
  });

  test("long fixed-height alternating and mixed-height runs retain precision", () => {
    const fixed = createTracker({ threshold: 1 });
    const mixed = createTracker({ threshold: 1 });
    observe(fixed, 0, WINDOW, 350);
    observe(mixed, 0, WINDOW, 350);
    for (let position = 1; position <= 14000; position += 1) {
      const odd = position % 2;
      const fixedResult = observe(fixed, 350 + odd * 0.25, WINDOW, 350);
      assert.equal(fixedResult.scrolledScreens, (350 + odd * 0.25) / 350);
      const mixedResult = observe(mixed, position, WINDOW, odd ? 350 : 700);
      if (position % 1400 === 0) {
        assert.equal(mixedResult.scrolledScreens, position * 1.5 / 700);
        assert.equal(mixedResult.badgeValue, position * 1.5 / 700);
      }
    }
  });

  test("the smallest positive threshold can be reached without treating zero as progress", () => {
    const tracker = createTracker({ threshold: Number.MIN_VALUE, viewportHeight: 1 });
    assert.equal(observe(tracker, 0, WINDOW, 1).zoneIndex, -1);
    const shallow = observe(tracker, Number.MIN_VALUE, WINDOW, 1);
    assert.equal(shallow.scrolledScreens, Number.MIN_VALUE);
    assert.equal(shallow.zoneIndex, 0);
    assert.equal(shallow.notificationAction, "show");
    assert.equal(shallow.badgeValue, 0);
  });
});

describe("fractional thresholds and the badge", () => {
  // Reminder levels compare depth with the threshold exactly; the badge counts
  // completed screens while a level applies. Badge value 0 is an empty badge.
  const HEIGHT = 1000;

  function at(tracker, scrollTop) {
    return observe(tracker, scrollTop, WINDOW, HEIGHT);
  }

  function assertLevel(result, level, badge, label) {
    assert.equal(result.zoneIndex, level - 1, `${label}: reminder level`);
    assert.equal(result.notificationVisible, level > 0, `${label}: reminder visibility`);
    assert.equal(result.currentZoneIndex, level - 1, `${label}: visible level`);
    assert.equal(result.badgeValue, badge, `${label}: badge value`);
  }

  function halfScreenTracker() {
    const tracker = createTracker({ threshold: 0.5, viewportHeight: HEIGHT });
    at(tracker, 0);
    return tracker;
  }

  test("a 0.5 threshold shows the first reminder before the badge counts one screen", () => {
    const tracker = createTracker({ threshold: 0.5, viewportHeight: HEIGHT });
    for (const [position, level, badge, action] of [
      [0, 0, 0, "none"],
      [499, 0, 0, "none"],
      [500, 1, 0, "show"],
      [999, 1, 0, "none"],
      [1000, 2, 1, "replace"],
      [1500, 3, 1, "replace"],
      [2000, 3, 2, "none"],
    ]) {
      const result = at(tracker, position);
      assertLevel(result, level, badge, `${position}px`);
      assert.equal(result.notificationAction, action, `${position}px: action`);
    }
  });

  test("returning below one screen empties the badge while the first reminder still applies", () => {
    const tracker = halfScreenTracker();
    at(tracker, 500);
    assertLevel(at(tracker, 1000), 2, 1, "one full screen");

    const belowOne = at(tracker, 999);
    assertLevel(belowOne, 1, 0, "one pixel short of a screen");
    assert.equal(belowOne.notificationAction, "replace");

    const again = at(tracker, 1000);
    assertLevel(again, 2, 1, "one full screen again");
    assert.equal(again.notificationAction, "replace");
  });

  test("returning below a 0.5 threshold removes the reminder and starts a new cycle", () => {
    const tracker = halfScreenTracker();
    at(tracker, 500);
    at(tracker, 1000);
    at(tracker, 999);

    const surfaced = at(tracker, 499);
    assertLevel(surfaced, 0, 0, "below the threshold");
    assert.equal(surfaced.notificationAction, "hide");
    assert.equal(surfaced.dismissedZoneIndex, -1);

    const rearmed = at(tracker, 500);
    assertLevel(rearmed, 1, 0, "the threshold again");
    assert.equal(rearmed.notificationAction, "show");
  });

  test("dismissing a reminder keeps a nonzero badge, which still follows depth", () => {
    const tracker = halfScreenTracker();
    at(tracker, 500);
    assertLevel(at(tracker, 1000), 2, 1, "second level");

    const dismissed = tracker.dismiss();
    assert.equal(dismissed.notificationVisible, false);
    assert.equal(dismissed.dismissedZoneIndex, 1);
    assert.equal(dismissed.badgeValue, 1);

    const moved = at(tracker, 1001);
    assert.equal(moved.notificationAction, "none");
    assert.equal(moved.badgeValue, 1);

    // The first level was passed in this cycle, so it does not come back, and
    // the badge empties below one screen as it does with a visible reminder.
    const belowOne = at(tracker, 999);
    assert.equal(belowOne.notificationAction, "none");
    assert.equal(belowOne.notificationVisible, false);
    assert.equal(belowOne.badgeValue, 0);

    assert.equal(at(tracker, 1000).badgeValue, 1);
    const third = at(tracker, 1500);
    assertLevel(third, 3, 1, "third level after the dismissal");
    assert.equal(third.notificationAction, "show");
  });

  test("a 1.5 threshold keeps the badge empty after one full screen until the threshold", () => {
    const tracker = createTracker({ threshold: 1.5, viewportHeight: HEIGHT });
    at(tracker, 0);
    assertLevel(at(tracker, 1000), 0, 0, "one full screen");
    assertLevel(at(tracker, 1499), 0, 0, "one pixel below the threshold");

    const reached = at(tracker, 1500);
    assertLevel(reached, 1, 1, "exactly at the threshold");
    assert.equal(reached.scrolledScreens, 1.5);
    assert.equal(reached.notificationAction, "show");

    assertLevel(at(tracker, 2999), 1, 2, "one pixel below the second level");
    assertLevel(at(tracker, 3000), 2, 3, "exactly at the second level");
    assertLevel(at(tracker, 4499), 2, 4, "one pixel below the third level");
    assertLevel(at(tracker, 4500), 3, 4, "exactly at the third level");

    at(tracker, 3000);
    assertLevel(at(tracker, 1500), 1, 1, "back at the threshold");
    const below = at(tracker, 1499);
    assertLevel(below, 0, 0, "back below the threshold with one full screen");
    assert.equal(below.notificationAction, "hide");
  });
});
