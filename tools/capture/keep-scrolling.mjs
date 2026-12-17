// One live tab throughout. Only the marketing caption and pointer are drawn
// by the harness. The content script owns the reminder, dismissal and badge.
export function scrollingFrame(progress) {
  function ease(start, end) {
    const t = Math.min(1, Math.max(0, (progress - start) / (end - start)));
    return t * t * (3 - 2 * t);
  }
  const screens = 4 + 3 * ease(0.03, 0.22) + 7 * ease(0.53, 0.82);
  const dismissed = progress >= 0.44;
  const caption = screens < 7 ? "Your first reminder is set for 7 screens."
    : !dismissed ? "You can dismiss the reminder."
    : screens < 14 ? "Keep scrolling at your own pace."
    : "The next reminder appears at twice your chosen depth.";
  return {
    screens,
    caption,
    dismissed,
    pointer: progress >= 0.31 && progress < 0.50,
    approach: ease(0.31, 0.41),
    press: progress >= 0.42 && !dismissed,
  };
}

export async function playKeepScrolling(page, count, saveFrame) {
  if (!Number.isInteger(count) || count < 32) throw new Error("The scrolling demo needs at least 32 frames.");
  const host = page.locator("#surfaced-notification-host");
  const pointer = page.locator("#demo-pointer");

  async function scroll(screens) {
    await page.evaluate(value => window.scrollTo(0, Math.floor(innerHeight * value)), screens);
    // Keep individual movements below the tracker's two-screen jump limit
    // even during fast offline rendering (100 ms trailing scroll throttle).
    await page.waitForTimeout(120);
  }

  for (let n = 1; n <= 4; n++) await scroll(n);
  let previous;
  for (let i = 0; i < count; i++) {
    const frame = scrollingFrame(i / (count - 1));
    if (frame.screens !== previous?.screens) await scroll(frame.screens);
    if ((frame.screens === 7 || frame.screens === 14) && frame.screens !== previous?.screens) {
      await host.waitFor({ state: "visible", timeout: 3000 });
    }
    if (frame.pointer) {
      // The tip follows the real mouse into the dismiss control in the
      // 640 × 400 viewport, then stays there briefly after the click.
      const x = 611 - 58 * frame.approach;
      const y = 287 + 66 * frame.approach;
      await page.mouse.move(x, y);
      await pointer.evaluate((el, point) => {
        document.body.append(el);
        el.hidden = false;
        el.style.left = `${point.x}px`;
        el.style.top = `${point.y}px`;
        el.classList.toggle("pressed", point.press);
      }, { x, y, press: frame.press });
    } else if (previous?.pointer) {
      await pointer.evaluate(el => { el.hidden = true; });
      await page.mouse.move(0, 0);
    }
    if (frame.dismissed && !previous?.dismissed) {
      await page.mouse.click(553, 353);
      await host.waitFor({ state: "detached", timeout: 3000 });
    }

    const depth = await page.evaluate(caption => {
      const screens = Math.floor(scrollY / innerHeight);
      document.querySelector(".capture-copy__title strong").textContent = `${screens} screens`;
      document.querySelector(".capture-copy__subtitle").textContent = caption;
      const badge = window.__SURFACED_CAPTURE__.runtimeMessages.filter(m => m.type === "SCROLL_DEPTH").at(-1)?.value;
      return { screens, badge: badge || 0, visible: !!document.getElementById("surfaced-notification-host") };
    }, frame.caption);
    const expectedBadge = depth.screens < 7 ? 0 : depth.screens;
    const visible = depth.screens >= 14 || (depth.screens >= 7 && !frame.dismissed);
    if (depth.badge !== expectedBadge || depth.visible !== visible) {
      throw new Error(`Unexpected scroll state at frame ${i}: ${JSON.stringify(depth)}`);
    }
    await saveFrame(i, depth);
    previous = frame;
  }
}
