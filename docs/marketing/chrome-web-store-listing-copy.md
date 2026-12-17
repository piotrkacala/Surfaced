# Chrome Web Store Listing Copy

**Status:** Draft for manual publishing in Chrome Web Store
**Last updated:** 2026-12-16

Prepared for Surfaced 1.5.0 for Chrome desktop. The localized summaries below match the package. Publication is a separate step.

References:

- Prepare package and manifest: https://developer.chrome.com/docs/webstore/prepare
- Store listing fields and image requirements: https://developer.chrome.com/docs/webstore/cws-dashboard-listing
- Privacy fields: https://developer.chrome.com/docs/webstore/cws-dashboard-privacy
- Program policies: https://developer.chrome.com/docs/webstore/program-policies/policies

## Package

Build `dist/surfaced-chrome-1.5.0.zip` with `./build.sh chrome`. The ZIP must contain `manifest.json` at the archive root.

## Product Details

### Name

| Locale | Name |
|---|---|
| English | `Surfaced – Infinite Scroll Reminder` |
| Polish | `Surfaced – Przypomnienia przy przewijaniu` |
| French | `Surfaced – Rappels pour le défilement infini` |

Version 1.5.0 includes the Polish and French names. The uploaded 1.4.1 package uses the English name in every locale.

### Category

Well-being

Chrome Web Store files mindfulness and self-help extensions under Well-being, which places Surfaced next to similar tools instead of general utilities.

### Summary

Chrome Web Store takes the summary from the manifest `description`, so it comes from `extensionDescription` in `shared/_locales/` and changes only with a new version. The limit is 132 characters.

- English: `Choose how many screens to scroll before a gentle reminder. Surfaced works locally and lets you keep scrolling.`
- Polish: `Ustaw, po ilu ekranach chcesz dostać przypomnienie. Surfaced działa lokalnie i pozwala Ci przewijać dalej.`
- French: `Choisissez le nombre d’écrans avant un rappel discret. Surfaced fonctionne en local. Vous pouvez continuer à faire défiler la page.`

### Default Language

English

### Detailed Description: English

By default, Surfaced shows a gentle reminder at the bottom of the page after you scroll 7 screens. You can change that number and keep scrolling when the reminder appears.

Where it helps

- Social feeds and endless timelines
- News sites that keep recommending more stories
- Forums, long discussions, and comment sections
- Pages and apps that keep loading more content as you scroll

Make it your own

- Choose how many screens to scroll before the first reminder
- Get follow-up reminders at 2× and 3× your chosen depth (14 and 21 screens by default)
- Write your own first reminder and preview how it will look
- Dismiss a reminder and still get the next one if you scroll deeper
- Turn Surfaced off on selected sites or set a different reminder depth for each
- Manage all your saved site settings in one place
- Pause reminders and toolbar badges across all tabs until Chrome restarts
- Back up your settings to a local file and restore them when needed

Once you reach your threshold, the toolbar badge shows how many full screens you’ve scrolled. It stays empty below one full screen. Surfaced follows your browser’s light or dark appearance preference and alerts you to page-access problems separately from issues with saved settings.

Works in Chrome on desktop.

A moment to notice

With infinite scroll, one story can lead straight into the next. If you find yourself doomscrolling through the news, a reminder marks the depth you chose and leaves the next step up to you.

One screen is the height of the visible page area. Scrolling down adds to your depth and scrolling up reduces it. This helps Surfaced keep track as a feed loads more content.

Private by design

Surfaced works entirely in your browser. No account, analytics, or remote services. Your settings stay on your device, and backup files are never uploaded. Nothing is sent to a server or synced between browsers.

Available in English, Polish, and French.

### Detailed Description: Polish

Surfaced wyświetla dyskretne przypomnienie u dołu strony, domyślnie po przewinięciu 7 ekranów. Możesz ustawić inną liczbę ekranów i przewijać dalej, nawet gdy przypomnienie jest widoczne.

Gdzie się przydaje

- W mediach społecznościowych z niekończącą się listą wpisów
- W serwisach informacyjnych, które wciąż polecają kolejne artykuły
- Na forach, w długich dyskusjach i sekcjach komentarzy
- Na stronach i w aplikacjach, które wczytują kolejne treści podczas przewijania

Dopasuj Surfaced do siebie

- Wybierz, po ilu ekranach pojawi się pierwsze przypomnienie
- Kolejne przypomnienia pojawią się przy dwukrotności i trzykrotności wybranego progu (domyślnie po 14 i 21 ekranach)
- Napisz własną treść pierwszego przypomnienia i sprawdź, jak będzie wyglądać
- Zamknij przypomnienie — kolejne nadal się pojawi, jeśli przewiniesz dalej
- Wyłącz Surfaced na wybranych stronach lub ustaw dla każdej z nich osobny próg
- Zarządzaj wszystkimi zapisanymi ustawieniami stron w jednym miejscu
- Wstrzymaj przypomnienia i wskaźniki na ikonie dodatku we wszystkich kartach do ponownego uruchomienia Chrome
- Zapisz kopię ustawień w pliku na swoim urządzeniu i przywróć ją, gdy będzie potrzebna

Po osiągnięciu progu na ikonie dodatku widać liczbę pełnych ekranów. Licznik pojawia się najwcześniej po przewinięciu jednego ekranu. Surfaced dostosowuje wygląd do preferencji jasnego lub ciemnego motywu w przeglądarce. Osobno informuje o problemach z dostępem do stron i z zapisanymi ustawieniami.

Działa w Chrome na komputerze.

Chwila na refleksję

Przy nieskończonym przewijaniu jedna wiadomość szybko ustępuje miejsca kolejnej. Gdy przeglądanie aktualności zamienia się w doomscrolling, przypomnienie daje Ci punkt odniesienia. Ty decydujesz, co dalej.

Jeden ekran to wysokość widocznego obszaru strony. Przewijanie w dół zwiększa wynik, a w górę go zmniejsza. Dzięki temu Surfaced może mierzyć głębokość także wtedy, gdy strona wczytuje kolejne treści.

Z myślą o prywatności

Surfaced działa w całości w przeglądarce. Nie wymaga konta, nie zbiera danych analitycznych i nie korzysta ze zdalnych usług. Ustawienia pozostają na Twoim urządzeniu, a pliki z ich kopią nie są nigdzie przesyłane. Nic nie trafia na serwer ani nie jest synchronizowane między przeglądarkami.

Dostępny po polsku, angielsku i francusku.

### Detailed Description: French

Par défaut, Surfaced affiche un rappel discret en bas de la page après 7 écrans de défilement. Vous pouvez choisir un autre nombre d’écrans et continuer à faire défiler la page même quand le rappel est visible.

Quand Surfaced est utile

- Sur les réseaux sociaux aux fils sans fin
- Sur les sites d’actualités qui recommandent toujours plus d’articles
- Dans les forums, les longues discussions et les commentaires
- Sur les pages et dans les applications qui chargent du contenu au fil du défilement

Adaptez Surfaced à vos habitudes

- Choisissez le nombre d’écrans à parcourir avant le premier rappel
- Les rappels suivants apparaissent au double et au triple du seuil choisi (14 et 21 écrans par défaut)
- Personnalisez le texte du premier rappel et prévisualisez son apparence
- Vous pouvez fermer un rappel et recevoir le suivant si vous continuez à descendre
- Désactivez Surfaced sur certains sites ou définissez un seuil différent pour chacun
- Gérez tous vos paramètres par site au même endroit
- Mettez les rappels et les indicateurs sur l’icône en pause dans tous les onglets jusqu’au redémarrage de Chrome
- Sauvegardez vos paramètres dans un fichier sur votre appareil et restaurez-les au besoin

Une fois le seuil atteint, l’icône de Surfaced indique le nombre d’écrans entiers parcourus, à partir du premier. L’extension suit votre préférence d’affichage clair ou sombre dans le navigateur. Elle signale séparément les problèmes d’accès aux pages et ceux liés aux paramètres enregistrés.

Fonctionne dans Chrome sur ordinateur.

Un instant pour prendre du recul

Avec le défilement infini, les nouvelles se succèdent sans interruption. Quand la lecture de l’actualité tourne au doomscrolling, le rappel vous donne un repère. À vous de décider de la suite.

Un écran correspond à la hauteur de la partie visible de la page. Descendre augmente la profondeur, remonter la réduit. Surfaced peut ainsi suivre votre progression même lorsque le fil charge de nouveaux contenus.

Le respect de votre vie privée

Surfaced fonctionne entièrement dans votre navigateur. Aucun compte, aucune analyse d’utilisation, aucun service distant. Vos paramètres restent sur votre appareil et vos fichiers de sauvegarde ne sont jamais envoyés ailleurs. Rien n’est transmis à un serveur ni synchronisé entre navigateurs.

Disponible en français, anglais et polonais.

## Graphic Assets

Choose the matching directory for each listing. Use `screenshots/` for English, `screenshots/pl/` for Polish and `screenshots/fr/` for French. All three contain the same four desktop images at 1280 × 800, in this order.

1. `amo-s1-desktop-reminder-context.png`
2. `amo-s2-reminder-depths.png`
3. `amo-s3-desktop-site-settings.png`
4. `amo-s4-desktop-custom-preview.png`

S5 shows Firefox for Android and belongs only in the AMO gallery.

Use `shared/icons/icon-128.png` for the store icon and `chrome-small-promo-tile.png` from the matching directory for the 440 × 280 tile. A 1400 × 560 marquee tile is optional.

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

Surfaced shows a local reminder after the user scrolls a chosen number of screens.

### Permission Justifications

#### `storage`

Surfaced uses persistent extension storage to save the reminder threshold, custom reminder text, global enabled state, per-site disable settings, and per-site threshold overrides locally. It also uses session storage for the optional pause-until-restart state and the count of completed imports. Surfaced does not use sync storage.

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
Surfaced stores persistent settings, the temporary session pause and the session’s import count locally in browser extension storage. Local JSON import/export files are not uploaded. Surfaced does not transmit user data off-device or use analytics, advertising, accounts, remote APIs, sync storage, or backend services.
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
