import { describe, expect, test } from "bun:test";
import {
  OPENBOT_ORB,
  ORB_PALETTES,
  type OrbName,
  orbPalette,
  type Rgb,
  seedHash,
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

  test("a Bot that was a calm color keeps it", () => {
    // Mint, sky, teal and lilac are kept wherever a seed lands on them, so those Bots look as they
    // did before Bots leaned calm.
    for (const seed of MANY) {
      const before = pickedBefore(seed);
      if (CALM.includes(before)) expect(orbPalette(seed).name).toBe(before);
    }
  });

  test("a loud color that moves goes to sky or teal", () => {
    let moved = 0;
    for (const seed of MANY) {
      const before = pickedBefore(seed);
      const now: OrbName = orbPalette(seed).name;
      if (now === before) continue;
      moved++;
      expect(CALM.includes(before)).toBe(false);
      expect(["sky", "teal"]).toContain(now);
    }
    expect(moved).toBeGreaterThan(0);
  });

  test("most Bots made in the app are a calm color, and every color still comes up", () => {
    const share = (name: string) =>
      GENERATED.filter((seed) => orbPalette(seed).name === name).length /
      GENERATED.length;
    // About four in five sky or teal, one in twelve orange, one in twenty-four each of the rest.
    expect(share("sky") + share("teal")).toBeGreaterThan(0.75);
    expect(share("orange")).toBeGreaterThan(0.04);
    expect(share("orange")).toBeLessThan(0.13);
    for (const loud of ["yellow", "pink", "red"]) {
      expect(share(loud)).toBeGreaterThan(0.02);
      expect(share(loud)).toBeLessThan(0.07);
    }
    // And never a starter's.
    expect(share("mint")).toBe(0);
    expect(share("lilac")).toBe(0);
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

  /*
   * Dogfooding (Sam, Dec 28): OpenBot's mark didn't look like the app icon's orb. OpenBot's orb is
   * read off on the same 3×3 grid as the icon's (desktop/src-tauri/icons/orb.png, from Figma
   * "OpenBot (MASTER)", App Icon), each cell the mean of the orb's pixels in it. These are the icon's
   * cells, sampled in Chromium on 2026-12-29: pink at the top left, through violet, to cyan at the
   * lower right.
   */
  const ICON_MESH: readonly Rgb[] = [
    [237, 138, 245],
    [215, 149, 250],
    [199, 196, 255],
    [198, 148, 248],
    [152, 157, 251],
    [105, 199, 255],
    [189, 172, 254],
    [142, 167, 254],
    [75, 194, 255],
  ];

  test("OpenBot's own orb reads as the app icon's, cell for cell", () => {
    expect(OPENBOT_ORB.mesh).toHaveLength(9);
    for (const [index, cell] of OPENBOT_ORB.mesh.entries())
      expect(oklabDistance(cell, ICON_MESH[index] as Rgb)).toBeLessThan(3.3);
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

/** Generated Bot ids, as the app makes them, and slugs, as a package names its Bots. */
const GENERATED = Array.from(
  { length: 4000 },
  (_, n) =>
    `agent_${n.toString(16).padStart(8, "0")}-7f0e-4c1e-9d55-${(n * 7919).toString(16).padStart(12, "0")}`,
);
const MANY = [
  ...GENERATED,
  ...Array.from({ length: 2000 }, (_, n) => `bot-${n.toString(36)}`),
];

const CALM: OrbName[] = ["mint", "sky", "teal", "lilac"];

/** The palette a seed picked before Bots leaned calm: its hash, steered off the starters'. */
function pickedBefore(seed: string): OrbName {
  if (!seed) return ORB_PALETTES[0].name;
  const count = ORB_PALETTES.length;
  const starters = ["general-assistant", "personal-assistant"].map(
    (starter) => seedHash(starter) % count,
  );
  const others = ORB_PALETTES.map((_, index) => index).filter(
    (index) => !starters.includes(index),
  );
  const hash = seedHash(seed);
  const index = hash % count;
  if (
    starters.includes(index) &&
    /^agent_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      seed,
    )
  )
    return ORB_PALETTES[others[Math.floor(hash / count) % others.length]].name;
  return ORB_PALETTES[index].name;
}

/** The distance between two colors in OKLab, ×100, as `orb-palette.ts` states its matches. */
function oklabDistance(a: Rgb, b: Rgb): number {
  const lab = ([r, g, b]: Rgb) => {
    const linear = (channel: number) => {
      const c = channel / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const [R, G, B] = [linear(r), linear(g), linear(b)];
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const [x, y] = [lab(a), lab(b)];
  return (
    100 *
    Math.hypot(
      (x[0] ?? 0) - (y[0] ?? 0),
      (x[1] ?? 0) - (y[1] ?? 0),
      (x[2] ?? 0) - (y[2] ?? 0),
    )
  );
}
