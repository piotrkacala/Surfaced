(function initializeSurfacedReminderView(root, factory) {
  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.SurfacedReminderView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";

  // The in-page reminder and the popup preview render the same card from here.
  // Page placement stays with the content script.
  const SVG_NS = "http://www.w3.org/2000/svg";
  // The extension icon's three chevrons; one more lights up per depth zone.
  const DEPTH_CHEVRONS = Object.freeze(["3,2 8,6 13,2", "3,6 8,10 13,6", "3,10 8,14 13,10"]);
  // Each zone's accent and icon tint. The deepest zone fills its tile with the
  // accent and draws the chevrons in the surface color.
  const DEPTH_COLORS = Object.freeze({
    light: Object.freeze({
      surface: "#ffffff",
      1: Object.freeze({ accent: "#0b8aa3", tint: "rgba(11, 138, 163, 0.1)" }),
      2: Object.freeze({ accent: "#2f63c4", tint: "rgba(47, 99, 196, 0.18)" }),
      3: Object.freeze({ accent: "#3f3d9e" }),
    }),
    dark: Object.freeze({
      surface: "#172530",
      1: Object.freeze({ accent: "#5fcfe1", tint: "rgba(95, 207, 225, 0.14)" }),
      2: Object.freeze({ accent: "#84a9ff", tint: "rgba(132, 169, 255, 0.24)" }),
      3: Object.freeze({ accent: "#aaa7ff" }),
    }),
  });

  const BASE_STYLES = `
    .notification {
      /* Light surface by default; deeper zones shift the accent toward deeper water. */
      --surface: ${DEPTH_COLORS.light.surface};
      --ink: #13293a;
      --muted: #5e7382;
      --border: rgba(19, 41, 58, 0.12);
      --hover: rgba(19, 41, 58, 0.07);
      --shadow:
        0 1px 2px rgba(10, 32, 48, 0.06),
        0 8px 20px rgba(10, 32, 48, 0.1),
        0 20px 44px -12px rgba(10, 32, 48, 0.22);
      --accent: ${DEPTH_COLORS.light[1].accent};
      --accent-tint: ${DEPTH_COLORS.light[1].tint};
      --chevron: var(--accent);
      --wave-height: 7px;

      box-sizing: border-box;
      display: flex;
      align-items: center;
      gap: 12px;
      position: relative;
      min-width: 0;
      padding: 10px 10px 10px 12px;
      border-radius: 16px;

      background: var(--surface);
      border: 1px solid var(--border);
      box-shadow: var(--shadow);
      color: var(--ink);

      font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      animation: surfaced-reminder-rise 0.44s cubic-bezier(0.22, 1, 0.36, 1) both;
    }

    .notification[data-depth="2"] {
      --accent: ${DEPTH_COLORS.light[2].accent};
      --accent-tint: ${DEPTH_COLORS.light[2].tint};
      --wave-height: 7.5px;
    }

    /* The deepest zone fills the icon tile instead of switching to alarm colors. */
    .notification[data-depth="3"] {
      --accent: ${DEPTH_COLORS.light[3].accent};
      --accent-tint: var(--accent);
      --chevron: var(--surface);
      --wave-height: 8px;
    }

    @keyframes surfaced-reminder-rise {
      from {
        opacity: 0;
        transform: translateY(14px);
      }
    }

    /* Clip only the waves, leaving the dismiss button's focus ring intact. */
    .notification__water {
      position: absolute;
      inset: 0;
      overflow: hidden;
      border-radius: inherit;
      pointer-events: none;
    }

    .notification__water svg {
      position: absolute;
      bottom: 0;
      left: 0;
      width: 200%;
      height: var(--wave-height);
      fill: var(--accent);
      opacity: 0.2;
    }

    .notification__water svg + svg {
      opacity: 0.3;
    }

    @keyframes surfaced-tide {
      to { transform: translateX(-50%); }
    }

    @media (prefers-reduced-motion: no-preference) {
      .notification__water--animated svg {
        animation: surfaced-tide 4.8s cubic-bezier(0.27, 0.12, 0.43, 1) 0.18s;
      }

      .notification__water--animated svg + svg {
        animation-timing-function: cubic-bezier(0.36, 0.2, 0.52, 1);
      }
    }

    .notification__icon {
      box-sizing: border-box;
      flex-shrink: 0;
      width: 32px;
      height: 32px;
      border-radius: 10px;
      background: var(--accent-tint);
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .notification__icon svg {
      display: block;
      width: 16px;
      height: 16px;
    }

    .notification__chevron {
      stroke: var(--chevron);
      opacity: 0.28;
      animation: surfaced-reminder-chevron 0.32s ease-out 0.16s both;
    }

    .notification__chevron:nth-child(2) {
      animation-delay: 0.24s;
    }

    .notification__chevron:nth-child(3) {
      animation-delay: 0.32s;
    }

    .notification__chevron--lit {
      opacity: 1;
    }

    @keyframes surfaced-reminder-chevron {
      from {
        opacity: 0;
        transform: translateY(-2px);
      }
    }

    .notification__text {
      flex: 1 1 auto;
      min-width: 0;
    }

    .notification__title {
      font-size: 15px;
      font-weight: 500;
      letter-spacing: -0.006em;
      color: var(--ink);
      line-height: 1.4;
      overflow-wrap: anywhere;
      display: -webkit-box;
      -webkit-line-clamp: 3;
      -webkit-box-orient: vertical;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .notification__close {
      box-sizing: border-box;
      flex-shrink: 0;
      appearance: none;
      width: 32px;
      height: 32px;
      margin: 0;
      padding: 0;
      border: 0;
      border-radius: 10px;
      background: transparent;
      color: var(--muted);
      display: flex;
      align-items: center;
      justify-content: center;
      transition: background-color 0.15s, color 0.15s;
    }

    .notification__close svg {
      display: block;
      width: 14px;
      height: 14px;
    }

    button.notification__close {
      cursor: pointer;
    }

    button.notification__close:hover {
      background: var(--hover);
      color: var(--ink);
    }

    button.notification__close:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
      color: var(--ink);
    }
  `;

  const NARROW_STYLES = `
    .notification {
      gap: 10px;
      padding-left: 10px;
      border-radius: 14px;
    }

    .notification__title {
      font-size: 14px;
    }
  `;

  const TOUCH_STYLES = `
    .notification {
      padding-top: 6px;
      padding-right: 6px;
      padding-bottom: 6px;
    }

    .notification__water svg {
      height: 5.5px;
    }

    .notification__close {
      width: 44px;
      height: 44px;
      border-radius: 12px;
    }
  `;

  const THEME_STYLES = `
    @media (prefers-color-scheme: dark) {
      .notification {
        --surface: ${DEPTH_COLORS.dark.surface};
        --ink: #e6eff4;
        --muted: #9db0bc;
        --border: rgba(255, 255, 255, 0.1);
        --hover: rgba(255, 255, 255, 0.08);
        --shadow:
          0 1px 2px rgba(0, 0, 0, 0.24),
          0 8px 22px rgba(0, 0, 0, 0.3),
          0 18px 36px -16px rgba(0, 0, 0, 0.3);
        --accent: ${DEPTH_COLORS.dark[1].accent};
        --accent-tint: ${DEPTH_COLORS.dark[1].tint};
      }

      .notification[data-depth="2"] {
        --accent: ${DEPTH_COLORS.dark[2].accent};
        --accent-tint: ${DEPTH_COLORS.dark[2].tint};
      }

      .notification[data-depth="3"] {
        --accent: ${DEPTH_COLORS.dark[3].accent};
        --accent-tint: var(--accent);
      }
    }

    @media (forced-colors: active) {
      .notification__water {
        display: none;
      }

      .notification__icon {
        border: 1px solid CanvasText;
      }

      .notification__chevron {
        stroke: CanvasText;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .notification,
      .notification__chevron {
        animation: none !important;
      }

      .notification__close {
        transition: none;
      }
    }
  `;

  // The desktop popup is narrower than the pages where reminders appear, so its
  // preview opts out of viewport-width adjustments and keeps the regular card.
  function createReminderStyles({ adaptToViewport = true } = {}) {
    const responsiveStyles = adaptToViewport
      ? `
        @media (max-width: 386px) {${NARROW_STYLES}}
        @media (max-width: 386px), (pointer: coarse) {${TOUCH_STYLES}}
      `
      : `
        @media (pointer: coarse) {${TOUCH_STYLES}}
      `;

    return BASE_STYLES + responsiveStyles + THEME_STYLES;
  }

  function createIconSvg(size) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    return svg;
  }

  // The zone icon: one lit chevron per depth zone. The reminder uses the
  // "notification" classes; the popup's reminder levels use "depth-mark" ones,
  // styled by createDepthMarkStyles(), with a heavier stroke for a smaller tile.
  function createDepthIcon(depth, { block = "notification", strokeWidth = "1.8" } = {}) {
    const iconWrap = document.createElement("div");
    iconWrap.className = `${block}__icon`;
    iconWrap.setAttribute("aria-hidden", "true");
    const svg = createIconSvg(16);

    DEPTH_CHEVRONS.forEach((points, index) => {
      const chevron = document.createElementNS(SVG_NS, "polyline");
      chevron.setAttribute(
        "class",
        index < depth ? `${block}__chevron ${block}__chevron--lit` : `${block}__chevron`
      );
      chevron.setAttribute("points", points);
      chevron.setAttribute("stroke-width", strokeWidth);
      chevron.setAttribute("stroke-linecap", "round");
      chevron.setAttribute("stroke-linejoin", "round");
      svg.appendChild(chevron);
    });

    iconWrap.appendChild(svg);
    return iconWrap;
  }

  function depthMarkTokens(colors) {
    return [1, 2, 3].map((depth) => `
      .depth-mark__icon[data-depth="${depth}"] {
        --depth-accent: ${colors[depth].accent};
        --depth-tint: ${depth === 3 ? "var(--depth-accent)" : colors[depth].tint};
        --depth-chevron: ${depth === 3 ? colors.surface : "var(--depth-accent)"};
      }
    `).join("");
  }

  // The reminder's zone icon at any size, in the same colors and both themes,
  // without the reminder's entrance animation. The tile size comes from its user.
  function createDepthMarkStyles() {
    return `
      .depth-mark__icon {
        box-sizing: border-box;
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: var(--depth-tint);
      }

      .depth-mark__icon svg {
        display: block;
        width: 50%;
        height: 50%;
      }

      .depth-mark__chevron {
        stroke: var(--depth-chevron);
        opacity: 0.28;
      }

      .depth-mark__chevron--lit {
        opacity: 1;
      }
      ${depthMarkTokens(DEPTH_COLORS.light)}

      @media (prefers-color-scheme: dark) {${depthMarkTokens(DEPTH_COLORS.dark)}}

      @media (forced-colors: active) {
        .depth-mark__icon {
          border: 1px solid CanvasText;
        }

        .depth-mark__chevron {
          stroke: CanvasText;
        }
      }
    `;
  }

  function createCloseIcon() {
    const svg = createIconSvg(14);
    const cross = document.createElementNS(SVG_NS, "path");
    cross.setAttribute("d", "M3.5 3.5l7 7m0-7l-7 7");
    cross.setAttribute("stroke", "currentColor");
    cross.setAttribute("stroke-width", "1.6");
    cross.setAttribute("stroke-linecap", "round");
    svg.appendChild(cross);
    return svg;
  }

  function createWaveLayer(d) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 200 8");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("focusable", "false");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
    return svg;
  }

  function createWater(preview) {
    const water = document.createElement("span");
    water.className = "notification__water";
    water.setAttribute("aria-hidden", "true");
    if (!preview) water.classList.add("notification__water--animated");

    // Each 100-unit half contains two crests, so the end matches the resting
    // shape. The offset front layer needs one extra repeat to cover the edge.
    water.append(
      createWaveLayer("M0 3.6 " + "c 10 -4 15 -4 25 0 s 15 4 25 0 ".repeat(4) + "V8H0Z"),
      createWaveLayer("M-10 5.1 " + "c 8 -3.2 17 -3.2 25 0 s 17 3.2 25 0 ".repeat(5) + "V8H0Z")
    );
    return water;
  }

  // A preview keeps the dismiss control visible but neither focusable nor
  // announced, and its message is not a live region while the user edits it.
  function createReminderCard({ depth, text, preview = false, dismissLabel = "", onDismiss = () => { } }) {
    const card = document.createElement("div");
    card.className = "notification";
    card.dataset.depth = String(depth);

    const textBlock = document.createElement("div");
    textBlock.className = "notification__text";

    const message = document.createElement("span");
    message.className = "notification__title";
    message.textContent = text;
    textBlock.appendChild(message);

    let close;
    if (preview) {
      close = document.createElement("span");
      close.setAttribute("aria-hidden", "true");
    } else {
      textBlock.setAttribute("role", "status");
      textBlock.setAttribute("aria-live", "polite");
      textBlock.setAttribute("aria-atomic", "true");

      close = document.createElement("button");
      close.type = "button";
      close.setAttribute("aria-label", dismissLabel);
      close.addEventListener("click", onDismiss);
    }
    close.className = "notification__close";
    close.appendChild(createCloseIcon());

    card.append(createDepthIcon(depth), textBlock, close, createWater(preview));
    return { card, message };
  }

  return Object.freeze({
    createDepthIcon,
    createDepthMarkStyles,
    createReminderCard,
    createReminderStyles,
  });
});
