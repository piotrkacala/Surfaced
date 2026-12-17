// The store gallery uses the same brand and waterline as S1. Keep the
// original caption layout for other fixtures and existing motion scenes.
export function setStageCopy(state) {
  document.documentElement.lang = state.language;
  const panel = document.getElementById("copyPanel");
  const brand = document.getElementById("copyEyebrow");
  const title = document.getElementById("copyTitle");
  brand.textContent = state.stageEyebrow;
  title.textContent = state.stageTitle;
  document.getElementById("copySubtitle").textContent = state.stageSubtitle;
  panel.hidden = !state.stageTitle && !state.stageSubtitle;

  if (state.stageAccent) {
    document.querySelector(".stage").classList.add("stage--gallery");
    const icon = new Image();
    icon.src = "../../shared/icons/icon.svg";
    icon.alt = "";
    brand.prepend(icon);
    const accent = document.createElement("strong");
    accent.textContent = state.stageAccent;
    title.append(" ", accent);
  }
}
