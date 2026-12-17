import { playKeepScrolling } from "./keep-scrolling.mjs";

const DEFAULT_TEXT = "You've drifted pretty far. Come up for air.";
// The fixtures are under ten screens long, so scenes that go past the first zone
// need a threshold low enough for its later zones to be reachable.
const DEPTH_SCENE_THRESHOLD = "1.5";

// The gallery uses 1280x800 images. CLOSE_UP enlarges the page and reminder
// by using half the viewport at double density.
const CLOSE_UP = { viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 };
// The desktop popup scenes enlarge the popup and give it a window-like height,
// so it fits the frame as a whole and scrolls inside like the real popup.
const POPUP_WINDOW = { popupZoom: "1.4", popupHeight: "531" };

export function capturePageOptions({ viewport = { width: 1280, height: 800 }, deviceScaleFactor, colorScheme, params } = {}) {
  return {
    viewport,
    ...(deviceScaleFactor ? { deviceScaleFactor } : {}),
    // The reminder skips its entrance animation, so every frame shows a settled state.
    reducedMotion: "reduce",
    ...(params?.locale ? { locale: params.locale } : {}),
    ...(colorScheme ? { colorScheme } : {}),
  };
}

// Only marketing copy lives here. Omitting "text" lets the browser stub use
// the production locale for the first reminder and its dismiss label.
const REMINDER_CONTEXT = {
  en: {
    title: "A reminder after",
    accent: "7 screens",
    subtitle: "You choose the number of screens.\nYou can always keep scrolling.",
    feedMeta: "Signal 11 · Curated reading",
    feedTitle: "Designing for a more comfortable read",
    feedCopy: "The width of a column and the space between lines can change the pace of reading. Small adjustments can help readers find their place on the page.",
  },
  pl: {
    title: "Przypomnienie po",
    accent: "7 ekranach",
    subtitle: "Ty wybierasz liczbę ekranów.\nMożesz przewijać dalej.",
    feedMeta: "Lektura na dziś",
    feedTitle: "Jak projektować z myślą o skupieniu",
    feedCopy: "Dobry skład ułatwia lekturę na każdym ekranie. Odpowiednia szerokość kolumny i odstępy między wierszami pomagają odnaleźć się w tekście.",
  },
  fr: {
    title: "Un rappel après",
    accent: "7 écrans",
    subtitle: "Vous choisissez le nombre d’écrans.\nVous pouvez continuer à faire défiler la page.",
    feedMeta: "Lecture du jour",
    feedTitle: "Le confort de lecture au fil des pages",
    feedCopy: "La largeur des colonnes et l’espace entre les lignes changent le rythme de la lecture. Quelques ajustements suffisent pour mieux se repérer dans le texte.",
  },
};

// Keep the default English scene usable directly by the runner and harness.
function localized(params, translations) {
  return { translations, params: { ...params, locale: "en", ...translations.en } };
}

export const STATIC_SCENES = {
  "desktop-reminder-context": {
    output: "amo-s1-desktop-reminder-context.png",
    purpose: "Hero shot: the in-page reminder, large, on a softened feed.",
    amoCaptionEn: "A gentle reminder helps you notice how far you’ve scrolled.",
    amoCaptionPl: "Dyskretne przypomnienie pomaga zauważyć, jak daleko przewijasz.",
    amoCaptionFr: "Un rappel discret vous aide à remarquer jusqu’où vous avez fait défiler la page.",
    page: "/fixtures/marketing/feed.html",
    ...CLOSE_UP,
    colorScheme: "light",
    ...localized({
      scene: "desktop-reminder-context",
      fixture: "feed",
      threshold: "7",
      scrollScreens: "7",
      zone: "shallow",
      softPage: "1",
    }, REMINDER_CONTEXT),
  },
  "reminder-depths": {
    output: "amo-s2-reminder-depths.png",
    purpose: "The three reminder levels in order, each with the depth that triggers it.",
    amoCaptionEn: "Follow-up reminders appear at twice and three times your chosen depth.",
    amoCaptionPl: "Kolejne przypomnienia pojawiają się przy dwu- i trzykrotności wybranego progu.",
    amoCaptionFr: "Les rappels suivants apparaissent à deux puis trois fois la profondeur choisie.",
    page: "/tools/capture/reminder-depths.html",
    ...localized({ threshold: "7" }, {
      en: { title: "Three gentle", accent: "reminders", subtitle: "Set the first reminder at 7 screens and the next two appear at 14 and 21." },
      pl: { title: "Trzy poziomy", accent: "przypomnień", subtitle: "Przy progu 7 ekranów kolejne przypomnienia pojawią się po 14 i 21." },
      fr: { title: "Trois niveaux", accent: "de rappel", subtitle: "Avec un premier rappel à 7 écrans, les suivants apparaissent à 14 et 21 écrans." },
    }),
  },
  "desktop-site-settings": {
    output: "amo-s3-desktop-site-settings.png",
    purpose: "Desktop popup shot showing the reminder depth and a site-specific override.",
    amoCaptionEn: "Choose your reminder depth, then adjust it or turn Surfaced off on any site.",
    amoCaptionPl: "Wybierz próg przypomnienia, a potem zmień go lub wyłącz Surfaced na dowolnej stronie.",
    amoCaptionFr: "Choisissez votre seuil, puis ajustez-le ou désactivez Surfaced sur n’importe quel site.",
    page: "/tools/capture/popup-harness.html",
    ...localized({
      platform: "desktop",
      threshold: "7",
      tab: "https://forum.example/threads/signal-design",
      siteOverrides: "forum.example:11.5;news.example:9",
      popupZoom: "1.28",
      popupHeight: "560",
      popupScroll: "site",
    }, {
      en: { title: "A different", accent: "depth per site", subtitle: "Keep 7 screens as your default and choose 11.5 for the forum." },
      pl: { title: "Osobny próg", accent: "dla każdej strony", subtitle: "Ustaw domyślnie 7 ekranów, a na forum 11,5." },
      fr: { title: "Un seuil", accent: "par site", subtitle: "Gardez le seuil de 7 écrans par défaut et choisissez 11,5 pour le forum." },
    }),
  },
  "desktop-custom-preview": {
    output: "amo-s4-desktop-custom-preview.png",
    purpose: "Desktop popup shot showing custom shallow reminder text and live preview.",
    amoCaptionEn: "Write your own first reminder and preview how it will look.",
    amoCaptionPl: "Napisz własną treść pierwszego przypomnienia i sprawdź, jak będzie wyglądać.",
    amoCaptionFr: "Personnalisez le texte du premier rappel et prévisualisez son apparence.",
    page: "/tools/capture/popup-harness.html",
    ...localized({
      platform: "desktop",
      threshold: "7",
      tab: "https://reading.example/articles/quiet-patterns",
      popupZoom: "1.55",
      popupHeight: "430",
      popupScroll: "editor",
    }, {
      en: { title: "A reminder", accent: "in your words", subtitle: "Write your first reminder and see the preview as you type.", text: "Take a breath. How about a stretch?" },
      pl: { title: "Przypomnienie", accent: "po Twojemu", subtitle: "Napisz własny tekst pierwszego przypomnienia. Od razu zobaczysz go w podglądzie.", text: "Złap oddech. Może się przeciągniesz?" },
      fr: { title: "Un rappel", accent: "à votre façon", subtitle: "Rédigez le premier rappel et voyez le résultat au fil de la saisie.", text: "Respirez. Et si vous vous étiriez un peu ?" },
    }),
  },
  "android-popup": {
    output: "amo-s5-android-popup.png",
    purpose: "Firefox for Android popup in the dark theme, rendered in the harness.",
    amoCaptionEn: "Adjust your reminders in Firefox for Android, too.",
    amoCaptionPl: "Dopasuj przypomnienia do siebie także w Firefoksie na Androidzie.",
    amoCaptionFr: "Réglez aussi vos rappels dans Firefox pour Android.",
    page: "/tools/capture/popup-harness.html",
    colorScheme: "dark",
    ...localized({
      platform: "android",
      threshold: "7",
      tab: "https://reading.example/articles/quiet-patterns",
      popupHeight: "600",
      popupZoom: "1.2",
      popupScroll: "site",
    }, {
      en: { title: "Firefox", accent: "for Android", subtitle: "Choose your reminder depth right on your phone." },
      pl: { title: "Firefox", accent: "na Androidzie", subtitle: "Ustaw na telefonie, po ilu ekranach chcesz dostać przypomnienie." },
      fr: { title: "Firefox", accent: "pour Android", subtitle: "Choisissez sur votre téléphone le nombre d’écrans avant le premier rappel." },
    }),
  },
  "site-settings-list": {
    output: "amo-s6-site-settings-list.png",
    purpose: "Optional shot showing the saved per-site settings list.",
    amoCaptionEn: "Review, edit, or remove your saved site settings anytime.",
    amoCaptionPl: "Przeglądaj, zmieniaj i usuwaj zapisane ustawienia stron w dowolnej chwili.",
    amoCaptionFr: "Consultez, modifiez ou supprimez à tout moment vos paramètres enregistrés par site.",
    page: "/tools/capture/popup-harness.html",
    params: {
      platform: "desktop",
      title: "Review saved site rules anytime",
      subtitle: "Saved thresholds stay visible and easy to manage.",
      threshold: "7",
      tab: "https://forum.example/threads/signal-design",
      siteOverrides: "forum.example:11.5;news.example:9;research.example:14",
      overridesOpen: "1",
    },
  },
  "github-social-preview": {
    output: "github-social-preview.png",
    purpose: "Repository social preview: the hero composition in GitHub's 2:1 format.",
    page: "/fixtures/marketing/feed.html",
    viewport: { width: 640, height: 320 },
    deviceScaleFactor: 2,
    colorScheme: "light",
    params: {
      ...REMINDER_CONTEXT.en,
      scene: "github-social-preview",
      fixture: "feed",
      locale: "en",
      title: "Gentle scroll reminders",
      accent: "",
      subtitle: "Choose how many screens. Keep scrolling if you like.",
      threshold: "7",
      scrollScreens: "7",
      zone: "shallow",
      softPage: "1",
    },
  },
  "promo-tile-backdrop": {
    output: "promo-tile-backdrop.png",
    purpose: "Legacy backdrop: a softened long page with no caption.",
    page: "/fixtures/marketing/long-article.html",
    params: {
      fixture: "article",
      threshold: "7",
      zone: "shallow",
      text: DEFAULT_TEXT,
      softPage: "1",
    },
  },
  "chrome-small-promo-tile": {
    output: "chrome-small-promo-tile.png",
    purpose: "Chrome Web Store small promo tile with a real first-level preview.",
    page: "/tools/capture/chrome-small-promo-tile.html",
    viewport: { width: 440, height: 280 },
    colorScheme: "dark",
    ...localized({}, {
      en: { title: "A reminder after", accent: "7 screens", subtitle: "You choose how many." },
      pl: { title: "Przypomnienie po", accent: "7 ekranach", subtitle: "Ty wybierasz liczbę ekranów." },
      fr: { title: "Un rappel après", accent: "7 écrans", subtitle: "Vous choisissez le nombre d’écrans." },
    }),
  },
};

export function getStaticScene(name, locale = "en") {
  if (!Object.hasOwn(STATIC_SCENES, name)) {
    throw new Error(`Unknown static scene: ${name}`);
  }
  const scene = STATIC_SCENES[name];
  if (locale === "en") return scene;
  if (!scene.translations || !Object.hasOwn(scene.translations, locale)) {
    throw new Error(`No ${locale} translation for ${name}`);
  }
  return {
    ...scene,
    output: `${locale}/${scene.output}`,
    params: { ...scene.params, ...scene.translations[locale], locale },
  };
}

export const MOTION_SCENES = {
  "anim-keep-scrolling": {
    outputDir: "anim-keep-scrolling",
    purpose: "Dismiss the first reminder at 7 screens and scroll to the second at 14.",
    frames: 120,
    play: playKeepScrolling,
    page: "/fixtures/marketing/feed.html",
    ...CLOSE_UP,
    colorScheme: "light",
    params: {
      fixture: "feed",
      locale: "en",
      motion: "keep-scrolling",
      title: "You’ve scrolled",
      accent: "4 screens",
      threshold: "7",
      zone: "shallow",
      scrollScreens: "0",
      softPage: "1",
      feedCopy: REMINDER_CONTEXT.en.feedCopy,
    },
  },
  "anim-preview-edit": {
    outputDir: "anim-preview-edit",
    purpose: "Frame sequence for editing the shallow reminder and watching the preview update.",
    frames: 24,
    build(progress) {
      return {
        page: "/tools/capture/popup-harness.html",
        params: {
          platform: "desktop",
          title: "Say it in your own words",
          subtitle: "Write the first reminder and see it before it appears on a page.",
          threshold: "7",
          motion: "preview-edit",
          progress: progress.toFixed(4),
          tab: "https://reading.example/articles/quiet-patterns",
          ...POPUP_WINDOW,
          popupScroll: "end",
        },
      };
    },
  },
  "anim-reminder-depth": {
    outputDir: "anim-reminder-depth",
    purpose: "Frame sequence showing the reminder appearing as depth increases.",
    frames: 20,
    build(progress) {
      return {
        page: "/fixtures/marketing/feed.html",
        ...CLOSE_UP,
        params: {
          fixture: "feed",
          title: "A gentle cue for endless scroll",
          subtitle: "Know when the feed has gone deeper than planned.",
          threshold: DEPTH_SCENE_THRESHOLD,
          motion: "depth",
          progress: progress.toFixed(4),
          text: DEFAULT_TEXT,
          softPage: "1",
        },
      };
    },
  },
  "anim-site-override": {
    outputDir: "anim-site-override",
    purpose: "Frame sequence showing a site-specific threshold override being enabled and adjusted.",
    frames: 22,
    build(progress) {
      return {
        page: "/tools/capture/popup-harness.html",
        params: {
          platform: "desktop",
          title: "Your depth, tuned for each site",
          subtitle: "Set it once, then adjust it or switch Surfaced off where you need to.",
          threshold: "7",
          motion: "site-override",
          progress: progress.toFixed(4),
          tab: "https://forum.example/threads/signal-design",
          ...POPUP_WINDOW,
        },
      };
    },
  },
};

export const PRIMARY_STATIC_SCENE_IDS = [
  "desktop-reminder-context",
  "reminder-depths",
  "desktop-site-settings",
  "desktop-custom-preview",
  "android-popup",
];
