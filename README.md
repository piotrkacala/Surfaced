# Surfaced – Infinite Scroll Reminder

Choose how many screens to scroll before Surfaced gives you a gentle reminder. The default is **7 screens**. You can always keep scrolling.

- [Install for Firefox on desktop and Android](https://addons.mozilla.org/firefox/addon/surfaced/)
- [Install for Chrome on desktop](https://chrome.google.com/webstore/detail/bpbidikjpaffmpcbincadomhbfnoaaem)

Surfaced runs [locally in your browser](#privacy). No account, analytics or external services.

![After 7 screens, a dismissible Surfaced reminder appears at the bottom of the feed with one teal chevron and the message “You've drifted pretty far. Come up for air.”](screenshots/amo-s1-desktop-reminder-context.png)

Project source: https://github.com/piotrkacala/Surfaced

Please add bug reports and feature requests as GitHub Issues there.

---

## Why Surfaced?

Infinite scroll removes natural stopping points. There is no bottom, no page break, and often no clear sense of how far you have gone. Surfaced adds that missing depth cue without blocking the page or breaking your flow.

It is meant to feel calm, not punitive: a quiet tap on the shoulder when you have drifted farther than intended.

---

## What it does

- Reminds you after a scroll-depth threshold you choose, measured in screens.
- Shows deeper follow-up reminders at `2×` and `3×` your chosen threshold, and lists all three in the popup.
- Lets you customize the first reminder text and preview it in the popup.
- Keeps in-page reminders focused on awareness: message, source icon, and dismiss only.
- Includes a complete site manager for per-site enablement and threshold overrides.
- Lets you pause reminders and badge updates on every tab until the browser restarts.
- Imports and exports all persistent settings as a local JSON file.
- Diagnoses page-access problems separately from local settings storage.
- Shows how many full screens deep you are in the toolbar badge once you reach your threshold.
- Measures depth in screens: scrolling down adds to it and scrolling up reduces it. This keeps track better on long feeds and apps that load more content than checking the page position.

---

## What it looks like

Browse the screenshots in [English](screenshots/), [Polish](screenshots/pl/) or [French](screenshots/fr/).

**Dismiss a reminder and keep scrolling**

![A reader dismisses the first reminder after 7 screens, keeps scrolling and sees the next reminder at 14 screens.](screenshots/animations/anim-keep-scrolling.gif)

[Watch the eight-second demo (MP4)](screenshots/animations/anim-keep-scrolling.mp4) · [See all three levels (MP4)](screenshots/animations/anim-reminder-depth.mp4)

**Three reminder levels**

![The three Surfaced reminder levels at 7, 14, and 21 screens](screenshots/amo-s2-reminder-depths.png)

**Reminder depth and per-site settings**

![Surfaced per-site settings](screenshots/animations/anim-site-override.gif)

**Custom reminder preview**

![Surfaced custom reminder preview](screenshots/animations/anim-preview-edit.gif)

**Android popup**

![Surfaced Android popup](screenshots/amo-s5-android-popup.png)

---

## How it works

**1. Install the extension**  
Install Surfaced from [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/surfaced/) on Firefox desktop or Android. On Chrome desktop, install it from the [Chrome Web Store](https://chrome.google.com/webstore/detail/bpbidikjpaffmpcbincadomhbfnoaaem) or build the separate Chrome package from source with `./build.sh chrome`.

**2. Choose your threshold**  
Open the Surfaced popup and choose how many screens to scroll before the first reminder. The default is **7**, so the next two reminders come at 14 and 21 screens; the popup lists all three below the threshold. You can also enter a decimal such as `5.5`. Press Enter or leave the field to save, or press Escape to cancel.

**3. Browse normally**  
Surfaced runs quietly in the background. When you pass your threshold, a notification appears at the bottom of the page. It uses a light card, or a dark one when your browser prefers dark pages.

A small wave travels twice along the bottom of the reminder, then settles. It stays still if you prefer reduced motion and is hidden when your browser forces system colors.

**4. Go deeper, get stronger reminders**  
There are three depth zones. Each one lights another chevron in the reminder icon and shifts it toward deeper water:

| Zone | Trigger | Depth cue |
|---|---|---|
| Shallow | `1×` your threshold | One chevron, sea teal |
| Mid | `2×` your threshold | Two chevrons, ocean blue |
| Deep | `3×` your threshold | Filled icon, indigo |

**5. Dismiss or keep scrolling**  
Dismiss the current reminder with `✕`. If you scroll deeper, the next zone can still trigger. If you come back up below the threshold, the reminder clears and the cycle resets.

Pause and site controls intentionally stay in the popup so changing behavior remains a deliberate choice rather than an automatic response to each reminder.

**6. Pause for the browser session when needed**
Use **Pause until browser restarts** after the current-site settings in the popup to remove reminders and badges from every tab. While paused, a banner at the top of the popup offers **Resume now**, which starts a fresh cycle from each page's current position.

**7. Back up or move your settings locally**
Use **Export settings** to save all five persistent settings as a local JSON file. **Import settings** opens a local extension page that checks a backup and shows its file name, its export date, and what replacing your current settings would change, site by site. Nothing changes until you confirm. If your settings changed after you chose the file, nothing is replaced: the page shows the new comparison and asks you to confirm again. Desktop browsers open that page in a new tab; Firefox for Android continues in the current extension tab. Session pause is intentionally not included, and Surfaced does not upload or synchronize the file.

Backups are readable, indented JSON. Settings that would make that file larger than the 256 KiB (262,144 bytes) limit are saved as compact JSON instead: the same backup without indentation, with no text shortened and no site settings left out. Only when even the compact file would pass the limit does the export stop with an error. Import accepts any valid backup up to and including 256 KiB. When a backup's settings could not be exported again within that limit, the import page says so before you confirm: you can still import them, but keep the original file as your backup.

**8. Check the badge when you're deep**
Once you reach your threshold, the toolbar badge shows how many full screens deep you are, rounded down. It stays empty until you have scrolled at least one full screen, so with a threshold below one screen the first reminder appears before the badge. For example, with a threshold of `0.5`, the first reminder appears after half a screen and the badge shows `1` after one full screen. Closing a reminder leaves the badge as it is. The badge clears when you scroll back up below your threshold or to less than one full screen.

---

## Settings overview

| Setting | What it does |
|---|---|
| **Enabled** | Master on/off switch for Surfaced. While it is off, the popup header says so and every setting stays available. |
| **Reminder threshold** | Sets when the first reminder appears. Defaults to `7`. Supports any finite positive value. |
| **Enabled on this site** | Turns Surfaced off only for the current site. |
| **Use a different value on this site** | Applies a site-specific threshold override for the current host. Its reminder levels then appear below it, and the global threshold is labeled as the default for other sites. |
| **Manage site settings** | Opens every saved site configuration so you can switch a host on or off, edit its custom threshold or return it to the global threshold without changing whether it is on, or remove its saved settings so it follows your global settings again. |
| **First reminder text** | Updates the preview as you type and saves the message for the next time the first reminder is shown. Clearing the field or using Reset restores the default. Mid and deep reminders keep their own messages. |
| **Pause until browser restarts** | Temporarily stops reminders and badge updates on all tabs without changing saved settings. |
| **Import and export** | Saves or restores all persistent settings through a validated local JSON file. Export stays in the popup; import opens a durable local extension page and replaces the complete persistent settings set only after confirmation. |
| **Page access** | Appears at the top of the popup only when Surfaced cannot access supported pages, with a browser permission action to restore access. This is independent from the local settings storage status. |

The preview shows a hint when the message exceeds the card’s three visible lines. The full message is saved, and wrapping can vary with the available space on the page or device.

---

## Privacy

Surfaced is intentionally simple and local-first:

- no analytics
- no remote APIs
- no account
- no synced backend
- no `storage.sync`
- persistent settings stored only in `browser.storage.local`
- temporary global pause and a count of completed imports stored only in `browser.storage.session` and cleared by a browser restart or extension reload/update
- imported and exported JSON files handled locally on the device

Nothing leaves your browser.

---

## FAQ

**What is a "screen"?**  
One screen is one full height of the browser viewport. A threshold of `7` means seven screens of scroll depth. If the viewport changes height, earlier scrolling keeps the depth it earned and new movement uses the new height.

**Does Surfaced block websites or stop scrolling?**  
No. Surfaced is reminder-first, not blocker-first. It adds awareness without locking the interface.

**Will it slow down my browser?**  
No meaningful impact is expected. The scroll listener is passive and throttled.

**Why did it not show up on a page I expected?**  
Some sites use unusual virtual lists, custom scroll containers, or aggressive UI updates. Surfaced handles many of these better than a simple page-position check because it adds up scrolling in both directions, but some edge cases may still slip through. Also check whether the popup shows a **Page access** notice: missing host access does not mean your saved settings were reset.

**What happens on single-page apps or URL changes without a full reload?**  
Surfaced detects many in-app navigations and resets scroll tracking when you move to a new view, so the threshold applies fresh on the next page state.

**Is it available in other languages?**  
Yes. English, Polish, and French are supported, and Surfaced follows your browser language.

---

## License

GNU General Public License v3.0 (GPL-3.0).
