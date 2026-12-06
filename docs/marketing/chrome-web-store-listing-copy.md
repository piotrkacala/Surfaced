# Chrome Web Store Listing Copy

**Status:** Draft for manual publishing in Chrome Web Store
**Last updated:** 2026-11-11

This file contains ready-to-paste copy for the Chrome Web Store Developer Dashboard.

References:

- Prepare package and manifest: https://developer.chrome.com/docs/webstore/prepare
- Store listing fields and image requirements: https://developer.chrome.com/docs/webstore/cws-dashboard-listing
- Privacy fields: https://developer.chrome.com/docs/webstore/cws-dashboard-privacy
- Program policies: https://developer.chrome.com/docs/webstore/program-policies/policies

## Package

Upload:

```text
dist/surfaced-chrome-1.4.1.zip
```

The zip must contain `manifest.json` at the archive root.

## Product Details

### Name

| Locale | Name |
|---|---|
| English | `Surfaced – Infinite Scroll Reminder` |
| Polish | `Surfaced – Przypomnienia przy przewijaniu` |
| French | `Surfaced – Rappels pour le défilement infini` |

The Polish and French names are prepared for the next release. The uploaded 1.4.1 package uses the English name in every locale.

### Category

Well-being

Chrome Web Store files mindfulness and self-help extensions under Well-being, which places Surfaced next to similar tools instead of general utilities.

### Summary

Chrome Web Store takes the summary from the manifest `description`, so it comes from `extensionDescription` in `shared/_locales/` and changes only with a new version. The limit is 132 characters.

- English: `A gentle reminder when you've scrolled too deep. Set your own depth for doomscrolling and endless feeds. Private, no blocking.`
- Polish: `Dyskretne przypomnienie, gdy przewijasz zbyt daleko. Ustaw własny próg dla doomscrollingu i treści bez końca. Prywatnie, bez blokad.`
- French: `Un rappel discret quand vous faites défiler trop loin. Votre seuil pour le doomscrolling et les fils sans fin. Privé, sans blocage.`

### Default Language

English

### Detailed Description: English

Come up for air.

You open a page for a quick look. A few minutes later, you’re 20 screens deep.

Surfaced helps you notice when you’re getting lost in infinite scroll or doomscrolling. It measures how far down you scroll and shows a gentle reminder at a depth you choose, giving you a moment to pause and decide whether to keep going.

Where it helps

- Social feeds and endless timelines
- News sites that keep recommending more stories
- Forums, long discussions, and comment sections
- Pages and apps that keep loading more content as you scroll

Make it your own

- Choose how many screens to scroll before the first reminder
- Get follow-up reminders at twice and three times that depth
- Write your own first reminder and preview how it will look
- Dismiss a reminder and still get the next one if you scroll deeper
- Turn Surfaced off on selected sites or set a different reminder depth for each
- Manage all your saved site settings in one place
- Pause reminders and toolbar badges across all tabs until Chrome restarts
- Back up your settings to a local file and restore them when needed

Surfaced shows your current depth on its toolbar icon once you pass your chosen threshold. It follows your browser’s light or dark appearance preference and alerts you to page-access problems separately from issues with saved settings.

Works in Chrome on desktop.

A moment to notice

Endless feeds make it easy to lose track of how far you’ve scrolled. Surfaced gives you a quiet cue to notice that moment and choose what comes next. It leaves you free to browse, without blocking pages, setting timers, or making you feel guilty.

Depth is measured in screens: one screen is the height of the visible page area. Scrolling down adds to your depth; scrolling up reduces it. This helps Surfaced keep track as a feed loads more content.

Private by design

Surfaced works entirely in your browser. No account, analytics, or remote services. Your settings stay on your device, and backup files are never uploaded. Nothing is sent to a server or synced between browsers.

Available in English, Polish, and French.

### Detailed Description: Polish

Złap oddech.

Zaglądasz na stronę tylko na chwilę. Kilka minut później jesteś 20 ekranów niżej.

Surfaced pomaga zauważyć, kiedy wciąga Cię nieskończone przewijanie. Mierzy, jak daleko przewijasz stronę, i pokazuje dyskretne przypomnienie po wybranej przez Ciebie liczbie ekranów. To chwila, by się zatrzymać i zdecydować, czy chcesz przeglądać dalej.

Gdzie się przydaje

- W mediach społecznościowych z niekończącą się listą wpisów
- W serwisach informacyjnych, które wciąż polecają kolejne artykuły
- Na forach, w długich dyskusjach i sekcjach komentarzy
- Na stronach i w aplikacjach, które wczytują kolejne treści podczas przewijania

Dopasuj Surfaced do siebie

- Wybierz, po ilu ekranach pojawi się pierwsze przypomnienie
- Otrzymuj kolejne przypomnienia przy dwu- i trzykrotności wybranego progu
- Napisz własną treść pierwszego przypomnienia i sprawdź, jak będzie wyglądać
- Zamknij przypomnienie — kolejne nadal się pojawi, jeśli przewiniesz dalej
- Wyłącz Surfaced na wybranych stronach lub ustaw dla każdej z nich osobny próg
- Zarządzaj wszystkimi zapisanymi ustawieniami stron w jednym miejscu
- Wstrzymaj przypomnienia i wskaźniki na ikonie dodatku we wszystkich kartach do ponownego uruchomienia Chrome
- Zapisz kopię ustawień w pliku na swoim urządzeniu i przywróć ją, gdy będzie potrzebna

Po przekroczeniu ustawionego progu Surfaced pokazuje liczbę przewiniętych ekranów na ikonie dodatku. Dostosowuje wygląd do preferencji jasnego lub ciemnego motywu w przeglądarce. Osobno informuje o problemach z dostępem do stron i z zapisanymi ustawieniami.

Działa w Chrome na komputerze.

Chwila na refleksję

Gdy kolejne treści nie mają końca, łatwo przeoczyć, ile ekranów jest już za Tobą. Surfaced dyskretnie o tym przypomina i zostawia Ci decyzję, co dalej. Możesz swobodnie przeglądać strony — bez blokad, narzuconych limitów czasu i wzbudzania poczucia winy.

Głębokość przewijania jest mierzona w ekranach: jeden ekran to wysokość widocznego obszaru strony. Przewijanie w dół zwiększa wynik, a w górę go zmniejsza. Dzięki temu Surfaced może mierzyć głębokość także wtedy, gdy strona wczytuje kolejne treści.

Z myślą o prywatności

Surfaced działa w całości w przeglądarce. Nie wymaga konta, nie zbiera danych analitycznych i nie korzysta ze zdalnych usług. Ustawienia pozostają na Twoim urządzeniu, a pliki z ich kopią nie są nigdzie przesyłane. Nic nie trafia na serwer ani nie jest synchronizowane między przeglądarkami.

Dostępny po polsku, angielsku i francusku.

### Detailed Description: French

Remontez prendre l’air.

Vous ouvrez une page pour y jeter un coup d’œil. Quelques minutes plus tard, vous voilà 20 écrans plus bas.

Surfaced vous aide à remarquer quand vous vous laissez emporter par le défilement infini. L’extension mesure la distance parcourue et affiche un rappel discret au bout du nombre d’écrans que vous avez choisi. Un instant pour faire une pause et décider si vous souhaitez continuer.

Quand Surfaced est utile

- Sur les réseaux sociaux aux fils sans fin
- Sur les sites d’actualités qui recommandent toujours plus d’articles
- Dans les forums, les longues discussions et les commentaires
- Sur les pages et dans les applications qui chargent du contenu au fil du défilement

Adaptez Surfaced à vos habitudes

- Choisissez le nombre d’écrans à parcourir avant le premier rappel
- Recevez les rappels suivants à deux puis trois fois cette profondeur
- Personnalisez le texte du premier rappel et prévisualisez son apparence
- Fermez un rappel : le suivant pourra toujours apparaître si vous continuez à descendre
- Désactivez Surfaced sur certains sites ou définissez un seuil différent pour chacun
- Gérez tous vos paramètres par site au même endroit
- Mettez les rappels et les indicateurs sur l’icône en pause dans tous les onglets jusqu’au redémarrage de Chrome
- Sauvegardez vos paramètres dans un fichier sur votre appareil et restaurez-les au besoin

Une fois le seuil choisi dépassé, Surfaced affiche votre profondeur de défilement sur son icône dans la barre d’outils. L’extension suit votre préférence d’affichage clair ou sombre dans le navigateur. Elle signale séparément les problèmes d’accès aux pages et ceux liés aux paramètres enregistrés.

Fonctionne dans Chrome sur ordinateur.

Un instant pour prendre du recul

Quand le contenu défile sans fin, il est facile de perdre de vue le chemin parcouru. Surfaced vous donne un repère discret et vous laisse décider de la suite. Vous restez libre de naviguer, sans blocage des pages, sans limite de temps imposée et sans culpabilisation.

La profondeur se mesure en écrans : un écran correspond à la hauteur de la partie visible de la page. Descendre augmente la profondeur, remonter la réduit. Surfaced peut ainsi suivre votre progression même lorsque le fil charge de nouveaux contenus.

Le respect de votre vie privée

Surfaced fonctionne entièrement dans votre navigateur. Aucun compte, aucune analyse d’utilisation, aucun service distant. Vos paramètres restent sur votre appareil et vos fichiers de sauvegarde ne sont jamais envoyés ailleurs. Rien n’est transmis à un serveur ni synchronisé entre navigateurs.

Disponible en français, anglais et polonais.

## Graphic Assets

Current screenshots already match the required `1280x800` screenshot size:

- `screenshots/amo-s1-desktop-reminder-context.png`
- `screenshots/amo-s2-reminder-depths.png`
- `screenshots/amo-s3-desktop-site-settings.png`
- `screenshots/amo-s4-desktop-custom-preview.png`

Do not upload `screenshots/amo-s5-android-popup.png` here: it shows the Android popup, which the Chrome package does not include.

Chrome Web Store assets:

- Store icon: `128x128` px; use `shared/icons/icon-128.png`
- Small promo tile: `440x280` px; use `screenshots/chrome-small-promo-tile.png`
- Marquee promo tile: `1400x560` px PNG or JPEG, optional

## URLs

### Homepage URL

```text
https://github.com/piotrkacala/Surfaced
```

### Support URL

```text
https://github.com/piotrkacala/Surfaced/issues
```

### Privacy Policy URL

Use this after `PRIVACY.md` is pushed to GitHub:

```text
https://github.com/piotrkacala/Surfaced/blob/main/PRIVACY.md
```

## Privacy Tab

### Single Purpose Description

Surfaced provides local scroll-depth reminders that help users notice when they have gone deep into endless scrolling.

### Permission Justifications

#### `storage`

Surfaced uses persistent extension storage to save the reminder threshold, custom reminder text, global enabled state, per-site disable settings, and per-site threshold overrides locally. It also uses session storage for the optional pause-until-restart state. Surfaced does not use sync storage.

#### Host permission: `<all_urls>`

Surfaced needs to run its content script on pages where the user browses so it can measure local scroll depth and show reminders after the configured threshold. The extension does not transmit page URLs, page content, or scroll data to any remote service.

### Remote Code Use

Select:

```text
No, I am not using remote code.
```

Suggested explanation if a text field is shown:

```text
Surfaced does not load or execute remote code. All JavaScript, HTML, CSS, images, and locale files are bundled inside the extension package.
```

### Data Usage

Suggested selection:

```text
No user data is collected.
```

Suggested explanation if a text field is shown:

```text
Surfaced stores persistent settings and the temporary session pause locally in browser extension storage. Local JSON import/export files are not uploaded. Surfaced does not transmit user data off-device or use analytics, advertising, accounts, remote APIs, sync storage, or backend services.
```

### Limited Use Certification

Certify that Surfaced's data use complies with the Chrome Web Store Developer Program Policies. The extension does not sell, transfer, or use user data for unrelated purposes.

## Distribution Tab

Suggested initial settings:

- Visibility: Public, once assets and privacy URL are ready
- Distribution regions: All regions
- Pricing: Free
- In-app products: None

## Reviewer Test Instructions

```text
1. Load the extension in Chrome.
2. Open a long webpage or feed-like page.
3. Open the Surfaced toolbar popup.
4. Set a low reminder threshold, for example 1 screen.
5. Scroll down past the threshold and verify that a local in-page reminder appears.
6. Continue scrolling to verify follow-up reminders at 2x and 3x the threshold.
7. Reopen the popup and verify that settings can be saved.
8. Disable Surfaced for the current site and confirm reminders stop on that site.
9. Re-enable the site and set a site-specific threshold override.
10. Open Manage site settings and verify that saved disabled sites and overrides can both be edited or removed.
11. Export settings, import the local JSON file, review the preview, and confirm replacement.
12. Pause reminders until restart, verify reminders and badges clear, then resume.
13. Restart Chrome and verify that persistent settings remain saved while the session pause is cleared.
```

No account, login, remote service, or test credentials are required.
