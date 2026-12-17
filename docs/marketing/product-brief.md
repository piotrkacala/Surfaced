# Surfaced Product Brief

**Status:** Working brief  
**Last updated:** 2026-12-16

## One-line summary

Choose how many screens to scroll before a gentle reminder. You can always keep scrolling.

## Product in one paragraph

Surfaced measures how far you scroll in screens. By default, a small reminder appears at the bottom of the page after 7 screens. You can dismiss it or keep scrolling. If you continue down the page, the next reminders appear at 14 and 21 screens. You can change the first threshold globally or for individual sites. Everything runs locally in Firefox on desktop and Android or Chrome on desktop, without an account, analytics or external services.

## Problem

Infinite scroll removes natural stopping points. People open a page with a clear intention, then drift down the feed without noticing how much ground they have covered. The problem is not only time spent. It is the loss of orientation inside interfaces designed to make scrolling feel bottomless.

## Target audience

- Firefox users on desktop or Android who want lighter digital self-control.
- Chrome desktop users who want the same local, reminder-first experience.
- People who regularly browse feed-heavy or thread-heavy sites with long continuous scroll.
- Privacy-conscious users who prefer tools that stay fully local.

## Not the primary audience

- Users who want hard limits, blocking, or strict parental-control behavior.
- Users looking for analytics dashboards, synced accounts, or habit-tracking systems.
- Users on browsers outside Firefox and Chrome desktop, unless the product scope expands later.

## Product promise

**Come up for air.**

Surfaced gives people back a sense of depth and stopping cues inside endless scroll, without breaking the browsing flow.

## Core experience

- The user sets a reminder threshold in screens.
- Surfaced tracks signed, net cumulative scroll depth rather than relying only on raw page position.
- When the user crosses the chosen depth, a subtle bottom notification appears.
- Additional reminders appear at 2× and 3× the chosen threshold.
- Closing a reminder with `×` dismisses only the current level; a deeper level can still appear.
- Once the user reaches the threshold, the browser action badge shows how many full screens deep they are, rounded down. It stays empty below one full screen, so with a threshold of 0.5 the first reminder appears after half a screen and the badge shows 1 after one full screen.
- The user can customize the first reminder and configure per-site behavior.
- The user can manage all saved site rules, pause every tab until the browser restarts, and import or export persistent settings with a local JSON file.
- Page-access diagnostics are separate from persistent storage health, so a missing permission is not presented as lost settings.

## Key strengths to emphasize

- **Gentle by design:** reminder-first, not punishment-first.
- **Private by default:** no analytics, no remote APIs, no account, local storage only.
- **Firefox-first cross-browser support:** Firefox desktop and Android remain primary, with Chrome desktop supported as a separate package.
- **Built for modern scrolling:** signed, net cumulative depth helps with long feeds, SPA transitions, and non-trivial scroll behavior better than a simple `scrollY` threshold.
- **Flexible controls:** global threshold, custom values, complete per-site management, session pause, and local JSON import/export.

## Messaging priorities

Start with a concrete example. In the approved Variant C opening image, the highlighted “7 screens” explains when the reminder appears. The two lines below explain that the user chooses the number and can always keep scrolling. Show the real reminder on a softened feed in the reader’s language. Keep privacy and the installation choices easy to find.

## Messaging guardrails

Avoid:

- guilt-heavy productivity framing
- medicalized or addiction-style claims
- language that suggests surveillance or tracking beyond the browser
- implying the extension blocks feeds or enforces limits
- implying settings are synchronized between devices; Surfaced only offers user-managed local JSON transfer
- describing `7–14` as a hard threshold range; it is the recommended UI range, not the allowed value range

## Tone of voice

Calm, observant, slightly poetic, and non-judgmental. Surfaced should feel like a quiet tap on the shoulder, not a scolding productivity tool.

## Canonical positioning lines

- A reminder after 7 screens.
- You choose the number of screens.
- You can always keep scrolling.
- Come up for air.

## What future assets should show

- How quickly the threshold can be set.
- What the reminder looks like in context on a real page.
- That the product is subtle, not disruptive.
- That users can tune behavior for a specific site.
- When possible, that Surfaced exists on Firefox desktop, Firefox for Android, and Chrome desktop.
