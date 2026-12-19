import { describe, expect, test } from "bun:test";
import { scheme, TOKENS } from "../src/scheme";

/** [lightness, chroma, hue] of an oklch() value. */
function lch(value: string): [number, number, number] {
  const m = value.match(/^oklch\(([\d.]+) ([\d.]+) ([\d.]+)/);
  if (!m) throw new Error(`not oklch: ${value}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/**
 * The grays: every color with a faint tint. White and the light panel have none, and the accents
 * (the ring, the selected sidebar row, the empty pattern) and the status colors are far more
 * saturated. The chart colors are not grays at all; chart.test.ts holds them.
 */
function grays(mode: "light" | "dark") {
  return TOKENS.filter((token) => !token.startsWith("chart-"))
    .map((token) => [token, lch(scheme[mode][token])] as const)
    .filter(([, [, c]]) => c > 0 && c < 0.05);
}

/*
 * Each mode's grays come from one base, the sidebar's color, the way Linear builds its themes: they
 * share its hue and stay nearly neutral. Light leans a cool blue (272), dark Linear's own near-black
 * (286, with less tint). Every gray of a mode is one family, so no surface reads as a different gray.
 */
const FAMILY = {
  light: { hue: 272, tint: 0.012 },
  dark: { hue: 286, tint: 0.004 },
} as const;

describe("each mode's grays are one family", () => {
  for (const mode of ["light", "dark"] as const)
    test(`in ${mode}, every gray sits on hue ${FAMILY[mode].hue}, nearly neutral`, () => {
      const off = grays(mode).filter(
        ([, [, c, h]]) =>
          Math.abs(h - FAMILY[mode].hue) > 0.5 || c > FAMILY[mode].tint,
      );
      expect(off).toEqual([]);
    });

  test("the sidebar is the base: every gray of a mode shares its hue", () => {
    for (const mode of ["light", "dark"] as const) {
      const [, , hue] = lch(scheme[mode].sidebar);
      expect(hue).toBe(FAMILY[mode].hue);
    }
  });

  test("the indigo accents stay saturated", () => {
    for (const mode of ["light", "dark"] as const) {
      for (const token of [
        "ring",
        "sidebar-ring",
        "sidebar-accent",
        "empty-pattern-color",
      ] as const) {
        const [, c, h] = lch(scheme[mode][token]);
        expect(c).toBeGreaterThan(0.08);
        expect(h).toBeGreaterThan(270);
      }
    }
  });
});
