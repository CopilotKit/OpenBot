import { describe, expect, test } from "bun:test";
import {
  ORB_MESH,
  ORB_NAMES,
  ORB_TILT,
  orbLook,
  TILE_FIELDS,
} from "../src/lib/orb-look";
import { ORB_PALETTES, orbPalette } from "../src/lib/orb-palette";

/*
 * A Bot's orb and tile are drawn from its seed, in the palette `orbPalette` picks, so a Bot keeps
 * the color it had before the orb was drawn in code, and renaming it keeps it too.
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
  test("there is one orb and one tile for each of the eight palettes, in their order", () => {
    expect(ORB_NAMES).toHaveLength(ORB_PALETTES.length);
    for (const name of ORB_NAMES) {
      expect(ORB_MESH[name].mesh).toHaveLength(9);
      expect(TILE_FIELDS[name].length).toBeGreaterThan(0);
    }
  });

  test("a Bot's orb is in the palette `orbPalette` gives it", () => {
    for (const seed of SEEDS)
      expect(ORB_PALETTES[ORB_NAMES.indexOf(orbLook(seed).name)]).toBe(
        orbPalette(seed),
      );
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
