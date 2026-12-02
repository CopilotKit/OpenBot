import { describe, expect, test } from "bun:test";
import { ORB_TILT, orbLook } from "../src/lib/orb-look";
import { ORB_PALETTES, orbPalette } from "../src/lib/orb-palette";

/*
 * A Bot's orb is drawn from its seed, in the palette `orbPalette` picks: the one list of the eight
 * that Home's field draws from too, so a palette is the same wherever it is drawn.
 */

/** A hundred seeds like the app's: the starters, slugs and generated ids. */
const SEEDS = [
  "personal-assistant",
  "general-assistant",
  "knowledge",
  "risk-analyst",
  ...Array.from({ length: 48 }, (_, n) => `bot-${n}`),
  ...Array.from(
    { length: 48 },
    (_, n) =>
      `agent_${n.toString(16).padStart(8, "0")}-7f0e-4c1e-9d55-2f4a8c1b6e21`,
  ),
];

describe("orbLook", () => {
  test("each of the eight has its nine colors and a deeper shade, under its own name", () => {
    expect(ORB_PALETTES.map((palette) => palette.name)).toEqual([
      "mint",
      "violet",
      "periwinkle",
      "sky",
      "orange",
      "red",
      "lilac",
      "teal",
    ]);
    for (const palette of ORB_PALETTES) {
      expect(palette.mesh).toHaveLength(9);
      expect(palette.deep).toHaveLength(3);
    }
  });

  test("a Bot's orb is drawn in the palette `orbPalette` gives it", () => {
    for (const seed of SEEDS) {
      const { tilt, ...palette } = orbLook(seed);
      expect(palette).toEqual(orbPalette(seed));
    }
  });

  test("the starters keep the designers' colors: the Personal Assistant mint, the General Assistant lilac", () => {
    expect(orbLook("personal-assistant").name).toBe("mint");
    expect(orbLook("general-assistant").name).toBe("lilac");
  });

  test("the same seed always draws the same orb", () => {
    for (const seed of SEEDS) expect(orbLook(seed)).toEqual(orbLook(seed));
  });

  test("a Bot's folds turn at most a few degrees, and the starters' not at all", () => {
    const tilts = SEEDS.map((seed) => orbLook(seed).tilt);
    expect(tilts.slice(0, 2)).toEqual([0, 0]);
    for (const tilt of tilts)
      expect(Math.abs(tilt)).toBeLessThanOrEqual(ORB_TILT);
    // Two Bots of one color still differ: the tilts spread across the range.
    expect(new Set(tilts).size).toBeGreaterThanOrEqual(10);
  });
});
