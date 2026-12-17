# Surfaced release checklist

Use this checklist for every release candidate. Record the exact commit, browser
versions, device versions, artifact hashes, and evidence for manual checks. A
harness using stubbed WebExtension APIs does not replace a test of the installed
extension or the browser's permission panels.

## 1. Release identity and scope

- Confirm the intended release scope and review the complete diff from the last
  released tag.
- Update `android/manifest.json` first, then repeat the same version in
  `desktop/manifest.json` and `chrome/manifest.json`.
- Confirm that the extension ID and permission model changed only when intended.
- Confirm that README, privacy policy, ADRs, locale copy, and store listing copy
  describe the shipped behavior.
- Keep generated ZIP files out of Git. Do not tag or publish before all required
  gates have an explicit result.

## 2. Automated gates

Run at least:

```sh
node --test --test-isolation=none tests/*.test.js
node tests/browser-smoke.mjs
SURFACED_BROWSER=firefox node tests/browser-smoke.mjs
node tests/chromium-extension-smoke.mjs
bash -n build.sh
git diff --check
./build.sh
./build.sh desktop
./build.sh android
./build.sh chrome
./build.sh all
```

Additionally:

- run `node --check` for every JavaScript and MJS file;
- parse every JSON file with a real JSON parser;
- verify that English, Polish, and French locale keys and placeholders match;
- run `unzip -tq` for all four current-version ZIP files;
- inspect manifests, content/background entry points, and popup overlays in all
  artifacts;
- run `web-ext lint` on a freshly unpacked unified artifact and require zero
  errors, warnings, and notices attributable to the extension;
- run two consecutive complete builds and require identical SHA-256 for every
  artifact;
- record the final names and SHA-256 of unified, Firefox desktop test, Firefox
  Android test, and Chrome desktop artifacts.

## 3. Persistent-settings sentinel

Before upgrade and lifecycle tests, set a recognizable non-default value for
each of the five persistent settings:

1. global threshold, including a valid fractional or out-of-recommended-range
   value;
2. custom reminder text containing Unicode;
3. global enabled state;
4. at least two disabled domains;
5. at least two per-site threshold overrides.

Export the settings as a control file. After every update or restart, confirm
all five values, confirm that no sixth persistent key appeared, and verify that
session pause is not included in the export.

## 4. Firefox desktop

Test the exact unified artifact, preferably in a fresh profile and through the
same signed update channel used for release.

Do not load a temporary copy into a profile that has Surfaced installed. Both
use the same add-on ID, and removing the temporary copy clears the installed
copy's settings. Use a separate profile.

- Verify routed desktop popup rendering and complete Tab/Shift+Tab navigation,
  Space/Enter activation, visible focus, confirmations, retry states, permission
  restore focus, and import/export controls.
- With a screen reader, pause from the quiet action after the current-site
  settings and confirm the paused banner is announced with focus on
  **Resume now**; resume and confirm focus returns to the pause action.
- With an operating-system high contrast theme that forces colors, such as a
  Windows contrast theme, confirm that every popup switch, including those in
  the saved site list, shows its outline and its on or off position without
  hovering, and that keyboard focus on a switch is visible. Browser emulation
  in the automated smoke does not replace this check.
- With the real keyboard, enter `5.5` and `5.25` one character at a time in
  the global, current-site, and site-manager threshold fields. Confirm nothing
  is saved before Enter, leaving the field, a stepper, closing the popup, or
  the site manager's Save; exact values persist; and `0.5` stepper changes do
  not round them.
- In the real action popup, type `12` into the current-site threshold field
  and, without Enter, click Manage site settings once: the list opens on that
  first click and `12` is saved.
- With the browser in Polish or French, confirm the threshold fields show
  `5,5` like the reminder levels below them and accept both `5,5` and `5.5`,
  and that a screen reader announces a threshold field as a spin button with
  its value.
- From the real action popup, click import and confirm that a new persistent
  extension tab opens before invoking the native system file picker. Validate a
  Unicode export, malformed input, cancellation, preview focus, write retry, and
  completion after closing the import tab immediately after confirmation. Reopen
  the popup and confirm that all five accepted settings persisted atomically.
- Check the import page in light and dark appearance: start, invalid file,
  preview, failed write with the preview kept, and success stay legible, and the
  replace notice stands out. If Firefox's website appearance differs from its
  theme, record which one the import tab follows and whether the popup matches.
  After choosing a file with the mouse, note whether the preview title shows its
  focus ring.
- On the import page, check the file name and the export date in the browser's
  language, and that the comparison matches the popup's current values. Open
  the site changes with the keyboard and check a site that loses its custom
  threshold while staying disabled. With the preview open, change the threshold
  in the popup: the preview stays as it was. Replace settings must then replace
  nothing, show the new comparison and offer Review changes before another
  confirmation; change a setting again and confirm the next Replace settings is
  refused the same way. Reload or stop the extension right after confirming
  once, and record whether the page reports success, not applied, or Check
  again; it must never report an invalid backup.
- After a simulated failed popup write, choose a backup on the import page: it
  must show no comparison and no Replace settings, and ask you to retry the
  edit in the popup. Retry in the popup, then Try again on the import page: the
  comparison includes the saved edit. Verify an oversized export reports its
  specific error without downloading a file.
- On normal HTTP(S) pages verify window and element scrolling, all three reminder
  levels, `×`, badge, Home/back-to-top, End, an anchor or programmatic jump,
  virtual-list behavior, and SPA navigation.
- With one-digit and two-digit depths, check the toolbar badge on light and dark
  browser themes in Firefox and Chrome: the digits stay readable and the badge
  stays distinct from the icon.
- With a reminder visible, raise the threshold and confirm the reminder is
  replaced or hidden for the newly calculated zone. On local fixtures, confirm
  broad page CSS cannot hide the notification host and a trailing-dot hostname
  uses the same disabled-site and threshold-override settings as its canonical
  hostname.
- Confirm every reminder contains only the decorative Surfaced icon, message,
  and dismiss button; verify the calm announcement, visible keyboard focus,
  reduced motion, and no overflow at 320, 360, and 386 CSS pixels.
- In the real Add-ons permission panel revoke all-site access, reload the page,
  and confirm that page tracking stops while the five saved settings remain
  available. Missing or partial access must not appear as a storage reset.
- Restore access from a direct popup action, handle the native permission prompt,
  reload the page, and confirm verified access, focus/status behavior, reminder,
  and badge. Test partial access when the browser exposes it.
- Pause with multiple existing tabs, open another tab, then resume. Confirm badge
  and reminder clearing, no overdue reminder on resume, fresh session state after
  extension reload/update and browser restart, and unchanged persistent settings.
- With a reminder visible, follow a link, pause from the popup on the next page,
  and go Back. The restored page must drop its reminder and stop tracking; after
  resuming elsewhere and going Back again, it must start a fresh cycle. Repeat
  with both pause and resume made on the other page: the restored page must also
  drop its reminder and badge and start a fresh cycle. Without pausing, a
  restored page must show its badge and the same reminder again, without
  replaying its entrance; with a screen reader running, the restored reminder
  must not be announced a second time.
- At threshold `7`, scroll another tab four screens deep. Type `12` into the
  global threshold, then into the current-site threshold, pausing about one and
  then two seconds after the `1`. That tab must not show a reminder or badge for
  the intermediate `1`. Commit once with Enter, once by clicking another popup
  control, and once by closing the popup right after the last digit; reopen the
  popup each time and confirm `12` persisted. Then commit `2` and confirm the
  reminder and badge appear.
- Close the popup right after typing a fractional value, and again right after
  emptying the field: the fractional value persists, and the emptied field keeps
  the saved value. With a draft, press Escape: the draft is discarded. Record
  whether the popup stays open.
- On a site with a custom threshold, keep the popup open in a tab and import a
  backup that changes the global threshold and removes that site's custom
  value. The popup must show the imported values, with the custom value off.
  Change the reminder text, then Tab through the threshold fields: the import
  must stay intact. Repeat with a backup that replaces the custom value, and
  with an unsaved site-manager edit open during the import.

## 5. Chrome desktop

Load the exact unpacked Chrome artifact in a fresh profile.

- Repeat the core popup, persistence, scrolling, reminder, badge, site-manager,
  import/export, and session-pause checks.
- Repeat the slow threshold typing and popup-close checks from the Firefox
  section in the real toolbar popup, including closing it by clicking the page.
- Repeat the high contrast switch check from the Firefox section.
- Confirm that import opens the shared persistent import page in a new tab, uses
  the native file picker, and leaves the popup free to close normally.
- In the real Site access controls test no access or On click, a single-site
  grant, and all-site access. Reload affected pages after every change.
- Confirm honest `missing`, `partial`, denied, and restored states; saved settings
  must remain available and tracking must stay inactive where access is absent.
- Exercise both denial and approval of the native restore prompt. A successful
  request must be rechecked before the popup reports restored access.
- Restart Chrome and verify that persistent settings remain while session pause
  is cleared.
- Repeat the popup, reminder, import/export, errors, and accessible-name checks
  with the browser UI language set to French.

## 6. Signed upgrade

- Install the previously published, signed version in a fresh profile. Do not
  substitute an unpacked or temporary extension for this gate.
- Apply the five-setting sentinel and save a control export.
- Update in place, without uninstalling or clearing storage, through a signed
  build with the same extension ID and real update path.
- Compare all five values after the update and after a browser restart. Confirm
  the site manager, import/export, permission health, tracking, reminder, and
  badge still work.
- Confirm that temporary session pause follows the documented extension
  update/reload lifecycle and never becomes a persistent sixth setting.

## 7. Physical Firefox for Android

Responsive desktop mode does not satisfy this gate. Use a supported Firefox for
Android/Fenix version on a physical device.

- Confirm routing to the Android popup, portrait/landscape layout, real widths
  around 320, 360, and 386 CSS pixels, no overflow, and appropriate touch targets.
- On a site whose hostname has a long label without hyphens, confirm the site
  heading wraps, the current-site switch stays clear of its label, and the
  status message, site manager editor, and removal confirmation wrap on screen.
  With TalkBack, the switch announces its label and the hostname.
- Test the complete popup with touch and, when available, TalkBack and a hardware
  keyboard: labels, focus order, switches, manager, confirmations, retry states,
  session pause, import/export, and permission health.
- Confirm that import navigates the current extension tab instead of opening a
  second tab. Exercise the Android system file picker with a Unicode export/import,
  close-tab action, cancellation, and malformed input; no failure may partially
  replace settings. Check the import page layout in light and dark appearance.
- Test permission revoke, partial access when available, and restore through the
  real Fenix permission UI.
- Verify window and element scrolling, reminder levels, `×`, Home/back-to-top or
  equivalent, large jumps, SPA/virtual-list behavior, and reduced motion.
- Test multiple tabs, app/browser restart, and extension lifecycle: persistent
  local settings remain, while the session pause returns to active behavior.
- Repeat the slow threshold typing check with the on-screen keyboard. Commit
  with the keyboard's Enter or Done key, by tapping another control, and by
  leaving the popup with Back; reopen it and confirm the value. Tapping `−` or
  `+` while typing must save only the stepped value. Confirm a threshold field
  opens a decimal keypad and that its separator key works.
- Repeat the popup, reminder, import/export, errors, and TalkBack labels with
  the browser UI language set to French.

## 8. Targeted checks after threshold field or popup layout changes

Run these when a release changes threshold fields, their fitting, the popup
layout or the site manager. Pasting a long value is enough unless a step says
to type it.

- In the real Firefox and Chrome action popups, type
  `12.345678901234567890123456789` into the current-site threshold field and,
  without Enter, click Manage site settings once: the list opens on that click
  and the field shows `12.345678901234567`. Repeat on the global field, and on
  a saved site's own Edit button with the list open.
- Shift+ArrowUp in a threshold field selects text and saves nothing.
- Paste `0.004`, `123.75`, `1e+21`, `0.333333333333` and a 60-digit decimal
  into the global, current-site and site-manager fields at 320 CSS pixels in
  English, Polish and French: no digit is cut off, the popup does not scroll
  sideways, and a value that does not fit is written out in full below its
  field.
- On the physical phone from section 7, confirm `0.333333333333` is readable
  without focusing the field. After typing `1,` and about 60 zeros into the
  current-site field with the on-screen keyboard, one tap on Manage site
  settings must open the list.

## 9. Release completion

- Enter the result, environment, and evidence for every manual gate below.
- Rebuild from the exact intended commit after the last code change and record
  the final four SHA-256 values.
- Confirm the staging area contains only intended source, test, and maintained
  documentation files.
- Commit the release, tag that exact commit, and publish only the verified
  artifacts. Store checksums with the release notes.

| Gate | Environment/version | Result | Evidence or blocker |
|---|---|---|---|
| Automated suite and artifacts | | | |
| Firefox desktop installed extension | | | |
| Firefox permission panel | | | |
| Chrome installed extension and Site access | | | |
| Signed upgrade from previous release | | | |
| Physical Firefox Android/Fenix | | | |
