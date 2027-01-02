/**
 * The new design's neutrals a phone screen sets by style, picked from the generated palette (./redesign-palette.ts)
 * for the scheme in use. Beside a Bot's finish (./bot-finish.ts), these are the only colours a screen may set by
 * style, and only under the new design; everywhere else the scheme's classes draw it.
 *
 * Each has one purpose, as the design uses it:
 * - `soft`: the quietest words: a Bot group's heading in the Bots tab, "Later" in the dock, a day over a chat's messages.
 * - `muted-foreground`: a section's subhead: Subthreads' Pinned, For review and Subthreads, and Inbox's Now, Today,
 *   Later and each day.
 * - `sweep`: the room a swiped row leaves, under its action (the design's `.sweepAction`: the text colour at 9% over
 *   the page, made opaque).
 * - `dock-fill` and `dock-edge`: the request dock's face and its edge.
 * - `composer-face`: the message box's opaque face.
 * - `alert`: Delete, Leave and other destructive rows of a menu drawn on a sheet (the design's orange), words and symbol.
 *
 * This file stays free of the app's packages so its rule is tested on its own; screens read it through
 * `useRedesignColors` (./use-redesign-colors.ts).
 */
import { REDESIGN_PALETTE } from "./redesign-palette";

/** Every colour of the new design's palette the phone sets by style. */
export const PHONE_REDESIGN_COLORS = [
  "soft",
  "muted-foreground",
  "sweep",
  "dock-fill",
  "dock-edge",
  "composer-face",
  "alert",
] as const;

export type PhoneRedesignColor = (typeof PHONE_REDESIGN_COLORS)[number];

/** The phone's colours of the new design for one scheme, each a hex React Native draws. */
export type RedesignColors = Readonly<Record<PhoneRedesignColor, string>>;

const pick = (scheme: "light" | "dark"): RedesignColors =>
  Object.fromEntries(
    PHONE_REDESIGN_COLORS.map((name) => [name, REDESIGN_PALETTE[scheme][name]]),
  ) as RedesignColors;

/** Made once per scheme, so a screen gets the same object every render. */
const BY_SCHEME = { light: pick("light"), dark: pick("dark") } as const;

/**
 * The page's ground under the new design, as CSS variables over the scheme's: the design's phone pages are its
 * `background` (white, and #171719 in dark), where the scheme's is a grey. Set once over the whole app
 * (./redesign-ground.tsx), so every screen, its header and its tab bar, which draw with `bg-background` or read
 * `--color-background`, take it with no change of their own. Both names, as the HeroUI theme reads one through the
 * other. Empty where the new design is off: the scheme's own ground, today's app. Made once per scheme.
 */
const GROUND = {
  off: {},
  light: {
    "--background": REDESIGN_PALETTE.light.background,
    "--color-background": REDESIGN_PALETTE.light.background,
  },
  dark: {
    "--background": REDESIGN_PALETTE.dark.background,
    "--color-background": REDESIGN_PALETTE.dark.background,
  },
} as const;

export function redesignGround(
  on: boolean,
  scheme: string | null | undefined,
): Readonly<Record<string, string>> {
  if (!on) return GROUND.off;
  return scheme === "dark" ? GROUND.dark : GROUND.light;
}

/**
 * The new design's colours for the scheme in use, or null where the new design is off: there, a screen keeps the
 * scheme's classes and is today's app, unchanged. A scheme the phone doesn't say reads as light, as finishPaint does.
 */
export function redesignColors(
  on: boolean,
  scheme: string | null | undefined,
): RedesignColors | null {
  if (!on) return null;
  return scheme === "dark" ? BY_SCHEME.dark : BY_SCHEME.light;
}
