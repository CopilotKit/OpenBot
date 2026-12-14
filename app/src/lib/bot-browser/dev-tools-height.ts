/**
 * HOW TALL A PERSON KEEPS DEVELOPER TOOLS in a Bot's browser, as Chrome keeps the height of its docked DevTools. Kept
 * in this browser's storage under the person's id, so two people on one computer each keep their own, and read again
 * on the next visit. Storage that refuses (a private window, blocked site data) keeps it for as long as the page stays.
 */

/** The panel's height until the person drags it: room for about seven console lines under its two bars. */

import { localStore } from "@openbot/shared/browser-storage";

export const DEV_TOOLS_DEFAULT_HEIGHT = 256;
/** The shortest it goes: its bars and a few lines, so it never reads as closed. */
export const DEV_TOOLS_MIN_HEIGHT = 160;
/** The tallest share of the window it takes, so the Bot's page above it stays a screen to work in. */
export const DEV_TOOLS_MAX_SHARE = 0.6;
/** One press of an arrow key on the edge. */
export const DEV_TOOLS_STEP = 16;

const key = (personId: string) =>
  `openbot-bot-browser-dev-tools-height:${personId}`;

/** What this page holds for each person when storage won't. */
const held = new Map<string, number>();

/** The tallest the panel may be in a window this tall. */
export function devToolsMaxHeight(windowHeight: number): number {
  return Math.max(
    DEV_TOOLS_MIN_HEIGHT,
    Math.floor(windowHeight * DEV_TOOLS_MAX_SHARE),
  );
}

/** A height kept between the shortest and the tallest the window allows, in whole pixels. */
export function clampDevToolsHeight(
  height: number,
  windowHeight: number,
): number {
  if (!Number.isFinite(height)) return DEV_TOOLS_DEFAULT_HEIGHT;
  return Math.round(
    Math.min(
      devToolsMaxHeight(windowHeight),
      Math.max(DEV_TOOLS_MIN_HEIGHT, height),
    ),
  );
}

/** The height the person kept, or the default where they kept none or it isn't a number. */
export function storedDevToolsHeight(personId: string | undefined): number {
  if (!personId) return DEV_TOOLS_DEFAULT_HEIGHT;
  const kept = held.get(personId);
  if (kept !== undefined) return kept;
  try {
    const stored = Number(localStore().getItem(key(personId)));
    return stored > 0 ? stored : DEV_TOOLS_DEFAULT_HEIGHT;
  } catch {
    return DEV_TOOLS_DEFAULT_HEIGHT;
  }
}

/** Keep the height the person left the panel at. */
export function keepDevToolsHeight(
  personId: string | undefined,
  height: number,
) {
  if (!personId) return;
  try {
    localStore().setItem(key(personId), String(height));
    held.delete(personId);
  } catch {
    held.set(personId, height);
  }
}
