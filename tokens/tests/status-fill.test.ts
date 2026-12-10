import { describe, expect, test } from "bun:test";
import {
  contrast,
  hueDistance,
  oklchToRgb,
  over,
  parseOklch,
  type Rgb,
  rgbToOklch,
} from "../src/color";
import { type Mode, scheme, type Token } from "../src/scheme";

/*
 * A destructive or warning fill reads as its color, in light and in dark, and what is drawn on it
 * reads (docs/design-system.md, "Status fills").
 *
 * In dark, every destructive confirmation and red card used to come out a violet gray: the dark
 * `destructive` was a pale pink, and 10% of it laid over the dark blue-gray surfaces took the
 * surface's blue. A dark warning came out a flat gray-brown. A status fill is 10% in light and 20%
 * in dark, as shadcn's dark fills are (alert, button, menu item, invalid field, toast tile), and the
 * dark colors are as saturated as their words allow.
 *
 * Measured as the browser paints it: the color at the fill's strength laid over the surface in
 * sRGB (`over`), then read back as OKLCH. The fill must sit within 30° of its color's own hue and be
 * at least as colorful as the same fill is in light on a card, wherever it stands.
 */

/** A status fill's strength, as the primitives in app/src/components/ui write it. */
const FILL: Record<Mode, number> = { light: 10, dark: 20 };
/** Under the pointer: a button's and a chat bubble's. */
const HOVER: Record<Mode, number> = { light: 20, dark: 25 };
/** The icon's tile in an alert: its color at 10% again, over the fill. */
const TILE = 10;
const TONES = ["destructive", "warning"] as const;
/** How far a fill's hue may drift from its color's own, taking the surface's blue. */
const HUE_DRIFT = 30;
const TEXT = 4.5;
const NON_TEXT = 3;

/*
 * Where an alert stands. In light, not a muted row: light's muted is a lavender gray that turns a
 * 10% red toward rose (340°), which still reads as red there and isn't what broke.
 */
const GROUNDS: Record<Mode, Token[]> = {
  light: ["background", "card", "popover"],
  dark: ["background", "card", "popover", "muted"],
};
/** Where a destructive button, menu item or bubble stands. */
const CONTROL_GROUNDS: Token[] = ["background", "card", "popover"];

const rgb = (mode: Mode, token: Token) => oklchToRgb(scheme[mode][token]);
const at = (color: Rgb, percent: number): Rgb => ({
  ...color,
  alpha: (color.alpha * percent) / 100,
});
const fill = (mode: Mode, tone: Token, percent: number, under: Rgb) =>
  over(at(rgb(mode, tone), percent), under);

describe("a status fill", () => {
  for (const mode of ["light", "dark"] as const)
    for (const tone of TONES) {
      const hue = parseOklch(scheme[mode][tone]).h;
      // The same fill in light, on a card: how colorful a fill has to be to read as its color.
      const enough = rgbToOklch(
        fill("light", tone, FILL.light, rgb("light", "card")),
      ).c;

      for (const ground of GROUNDS[mode]) {
        const painted = fill(mode, tone, FILL[mode], rgb(mode, ground));

        test(`${mode}: ${tone} at ${FILL[mode]}% on ${ground} reads as ${tone}`, () => {
          const seen = rgbToOklch(painted);
          expect(hueDistance(seen.h, hue)).toBeLessThanOrEqual(HUE_DRIFT);
          expect(seen.c).toBeGreaterThanOrEqual(enough - 1e-9);
        });

        test(`${mode}: an alert's words and icon read on ${tone} on ${ground}`, () => {
          const words = rgb(mode, "foreground");
          expect(contrast(words, painted)).toBeGreaterThanOrEqual(TEXT);
          const tile = fill(mode, tone, TILE, painted);
          expect(contrast(rgb(mode, tone), tile)).toBeGreaterThanOrEqual(
            NON_TEXT,
          );
        });
      }
    }

  // A destructive button's, menu item's and bubble's words are `destructive` on the fill, at rest
  // and under the pointer.
  for (const mode of ["light", "dark"] as const)
    for (const ground of CONTROL_GROUNDS)
      for (const percent of [FILL[mode], HOVER[mode]])
        test(`${mode}: destructive words on destructive at ${percent}% on ${ground}`, () => {
          const painted = fill(mode, "destructive", percent, rgb(mode, ground));
          expect(
            contrast(rgb(mode, "destructive"), painted),
          ).toBeGreaterThanOrEqual(TEXT);
        });
});
