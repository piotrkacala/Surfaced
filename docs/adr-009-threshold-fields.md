# ADR-009: Threshold fields are localized text fields

**Date:** 2026-12-14
**Status:** Accepted

## Context

The popup's global and current-site threshold fields, and the site manager's
editor, were native `<input type="number">` fields. The popup writes numbers
in its own language: the three reminder levels under a field read `5,5`, `11`
and `16,5` in Polish. Measured in Chromium 158 and Firefox 151, a native
number field does not follow that language:

- Chromium shows and reads numbers in the browser's own UI language. It
  ignores `lang` on the field, its ancestors and the document. In English
  Chromium, typing `5,5` gives 55 and `1,234` gives 1234.
- Firefox follows `lang` on the field itself only. The popup's document
  language does not reach a field inside its shadow root, so the field falls
  back to the browser's language and can show `5.5` above `5,5`. A localized
  Firefox field writes `1e-7` as `0,0000001`, but keeps `1.7976931348623157e+308`
  with a point.
- The arrow keys step by one: from 5.5, Chromium gives 6.5 and Firefox 6.
- A script cannot read what a number field shows, only its canonical value, so
  the field cannot be sized to its text. Firefox 151 does not support
  `field-sizing`, and the add-on supports Firefox 140.

The fields were also a fixed 4.5 or 5 characters wide. Valid values such as
`0.004`, `123.75`, `1e+21` or `Number.MAX_VALUE` lost digits at the edges, and
what remained could read as a different valid number.

## Decision

Threshold fields are `<input type="text">` fields with `role="spinbutton"`,
`inputmode="decimal"`, `autocomplete="off"` and `spellcheck="false"`.

**Showing a value.** A field shows the shortest text that reads back as
exactly the stored number (`String(value)`), with the decimal symbol of the
popup's language (`browser.i18n.getUILanguage()`, as for the reminder levels)
and no grouping: `5.5` in English, `5,5` in Polish and French. Scientific
notation stays where the number needs it (`1e-7`, `1e+21`). Nothing is
rounded.

**Reading text.** A typed or pasted value is digits with at most one decimal
separator and an optional exponent, with surrounding spaces ignored. Either
`.` or `,` separates decimals, as does the language's own decimal symbol,
except where the language groups thousands with that character and the text
reads as such a group: in English `1,234` is refused, while `5,5`, `0,004` and
`1,2345` are read as decimals. Grouped text, inner spaces, signs other than a
leading `+`, `Infinity`, hexadecimal and overflowing values are refused. The
result must be a finite positive number (ADR-003). Every shown value reads
back as the same number, so focusing or leaving a field never changes it.

**Keys.** Enter, leaving the field, Escape and closing the popup work as in
ADR-007. ArrowUp and ArrowDown step by the `−` and `+` buttons' half screen
and commit at once, from a draft if there is one; in the site manager they
change the editor's draft and only Save writes it. With Shift, Ctrl, Alt or
Meta, or during text composition, the arrow keys keep their text editing
meaning, such as extending the selection, and change no value. The mouse
wheel does not change the field. A Save the site manager refuses marks its
editor invalid until the text reads as a threshold again; the corrected
draft still waits for Save.

**Fitting a value.** A field keeps its earlier width for ordinary values and
grows to show longer ones whole. If a value does not fit beside its unit, its
font shrinks, down to 18 px on desktop and 20 px on phones from 24 and 28 px,
keeping the field's height, so the control and its buttons never get smaller. If it still does not
fit, the unit moves below the value and the font may shrink to 15 px on
desktop and 16 px on phones. Past that, the field shows the start of the value
with an ellipsis and the whole value is written out below the control; the
field still holds and exposes the whole value, and focusing it scrolls to the
caret. Only the layout changes while typing: the text, caret and selection
stay as the user left them. The site manager's editor only shrinks, to 13 px;
past that, it shows its start with an ellipsis and its complete draft is
written out below it, while the row's summary keeps the saved value and wraps
instead of cutting it. Every field refits when its width changes, as when the
popup or phone is resized. The boxes that measure text sit in an empty clip,
so a long value never widens the popup or the site list.

A commit can make a field much shorter, and the popup moves up below it. A
commit made by pressing a pointer elsewhere therefore waits for the release
(ADR-007), so the click still reaches the control that was pressed.

## Rejected alternatives

- **A number field with `lang` on it:** fixes Firefox only, and leaves English
  Chromium reading `5,5` as 55.
- **A number field with `field-sizing: content`:** not available in the
  supported Firefox versions, and still unreadable by the popup.
- **A text overlay over a number field:** two texts for one value, and the
  overlay must hide whenever the field is focused or changed.
- **Accepting `,` as a decimal separator in every language:** would read an
  English `1,234` as 1.234, a thousandfold mistake.

## Consequences

- Both engines show, read and step a threshold the same way, in the popup's
  language, and the popup can size a field to the text it really shows.
- The browser no longer filters characters as they are typed; text that is
  not a threshold is refused when it would be committed, and the saved value
  is shown again (ADR-007).
- Screen readers hear a spin button whose value is the field's text.
- Values such as `1e+21` and `1.7976931348623157e+308` are shown in scientific
  notation in every language, as stored.
- Stored values, settings import and export, and the background are
  unchanged: they only ever handle numbers.
