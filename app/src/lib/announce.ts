/**
 * Say something to a screen reader once, politely, from a place that outlives the screen that said
 * it: a dialog that closes as it reports what it did (New Bot's "{name} created") takes its own live
 * region with it. One hidden status region on the page, kept for every announcement.
 */
export function announce(text: string) {
  if (typeof document === "undefined") return;
  let region = document.getElementById("openbot-announcer");
  if (!region) {
    region = document.createElement("div");
    region.id = "openbot-announcer";
    region.setAttribute("role", "status");
    region.setAttribute("aria-live", "polite");
    region.className = "sr-only";
    document.body.append(region);
  }
  // Emptied first, so the same words said twice are read twice.
  region.textContent = "";
  const target = region;
  window.setTimeout(() => {
    target.textContent = text;
  }, 50);
}
