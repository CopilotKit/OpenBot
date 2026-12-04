import { describe, expect, test } from "bun:test";
import {
  OPENBOT_ORB,
  ORB_PALETTES,
  orbPalette,
  type Rgb,
} from "../src/lib/orb-palette";

/*
 * A Bot's orb color comes from its seed (`avatarSeed`, the Bot's id by default), never its name,
 * so renaming a Bot keeps its color.
 */

const SEEDS = [
  "general-assistant",
  "knowledge",
  "risk-analyst",
  "expense-review",
  "research-desk",
  "meeting-follow-ups",
  "release-notes",
  "onboarding-buddy",
  "ticket-triage",
  "vendor-review",
];

describe("orbPalette", () => {
  test("the same seed always gives the same palette", () => {
    for (const seed of SEEDS) expect(orbPalette(seed)).toBe(orbPalette(seed));
  });

  test("every palette is one of the eight", () => {
    expect(ORB_PALETTES).toHaveLength(8);
    for (const seed of SEEDS) expect(ORB_PALETTES).toContain(orbPalette(seed));
  });

  test("a roster of ten Bots shows at least five colors", () => {
    expect(new Set(SEEDS.map(orbPalette)).size).toBeGreaterThanOrEqual(5);
  });

  test("generated Bot seeds that collide with a starter use another palette", () => {
    expect(orbPalette("general-assistant")).toBe(ORB_PALETTES[6]);
    expect(orbPalette("personal-assistant")).toBe(ORB_PALETTES[0]);

    const generatedSeeds = [
      "agent_9b1c6f0e-7f0e-4c1e-9d55-2f4a8c1b6e21",
      "agent_9b1c6f0e-7f0e-4c1e-9d55-2f4a8c1b6e23",
    ];
    const palettes = generatedSeeds.map(orbPalette);
    for (const palette of palettes) {
      expect(palette).not.toBe(orbPalette("general-assistant"));
      expect(palette).not.toBe(orbPalette("personal-assistant"));
    }
    expect(new Set(palettes).size).toBe(generatedSeeds.length);
  });

  test("a generated Bot outside the starter palettes keeps its palette", () => {
    expect(orbPalette("agent_9b1c6f0e-7f0e-4c1e-9d55-2f4a8c1b6e27")).toBe(
      ORB_PALETTES[4],
    );
  });

  test("no two palettes share a hue, and only one is purple", () => {
    // A palette's hue is its ground's, the middle of the mesh, which fills most of a small orb.
    // Before, violet, periwinkle and lilac were all purple, and a sidebar of Bots read as purple.
    const grounds = ORB_PALETTES.map((palette) => hue(palette.mesh[4]));
    for (let a = 0; a < grounds.length; a++)
      for (let b = a + 1; b < grounds.length; b++)
        expect(
          hueDistance(grounds[a], grounds[b]),
          `${ORB_PALETTES[a].name} and ${ORB_PALETTES[b].name} are too alike`,
        ).toBeGreaterThanOrEqual(15);
    const purple = (h: number) => h >= 230 && h <= 300;
    expect(
      ORB_PALETTES.filter((palette) => purple(hue(palette.mesh[4]))).map(
        (palette) => palette.name,
      ),
    ).toEqual(["lilac"]);
  });

  test("OpenBot's own orb is no Bot's", () => {
    expect(ORB_PALETTES).not.toContain(OPENBOT_ORB);
    expect(ORB_PALETTES.map((palette) => palette.name)).not.toContain(
      OPENBOT_ORB.name,
    );
  });

  test("an empty seed gives the first palette", () => {
    expect(orbPalette("")).toBe(ORB_PALETTES[0]);
  });
});

/** A color's hue, 0–360. */
function hue([r, g, b]: Rgb): number {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h =
    max === r
      ? ((g - b) / d) % 6
      : max === g
        ? (b - r) / d + 2
        : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
}
