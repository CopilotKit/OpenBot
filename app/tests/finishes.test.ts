import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { FINISHES, FINISH_NAMES } from "@openbot/tokens/finishes";
import { ADDED, SURFACES } from "@openbot/tokens/redesign";
import Color from "colorjs.io";
import { botFinish } from "@/lib/finish";
import { orbLook } from "@/lib/orb-look";
import { ORB_PALETTES, orbPalette } from "@/lib/orb-palette";

/*
 * The 16 finishes, as a person meets them: readable in both themes, the same family a Bot had
 * before, and painted wherever the page names one.
 */

/** WCAG 2.1 contrast, unrounded. Coral's and Sun's Send clear 4.5 by about 0.05. */
const contrast = (a: string, b: string) =>
  new Color(a).contrast(new Color(b), "WCAG21");

const MODES = ["light", "dark"] as const;
const TEXT = 4.5;
const EDGE = 3;

test("Delete reads on the page, the side panel and a menu, in both themes", () => {
  const below: string[] = [];
  for (const mode of MODES)
    for (const ink of ["alert", "page-danger"])
      for (const ground of ["background", "popover"]) {
        const ratio = contrast(
          ADDED[ink]?.[mode] as string,
          SURFACES[ground]?.[mode] as string,
        );
        if (ratio < TEXT) below.push(`${ink} on ${ground}, ${mode}: ${ratio}`);
      }
  expect(below).toEqual([]);
});

describe("every finish is readable in both themes", () => {
  for (const finish of FINISHES) {
    for (const mode of MODES) {
      const paint = finish[mode];
      const box = paint.composer;
      const ink = SURFACES.foreground?.[mode] as string;
      test(`${finish.label}, ${mode}`, () => {
        // Send empty and ready, and the quick replies: the design's measured pairs.
        const pairs = {
          idle: contrast(box.idleInk, box.idleFill),
          ready: contrast(box.readyInk, box.readyFill),
          choice: contrast(box.choiceInk, box.choiceFill),
        };
        for (const [state, ratio] of Object.entries(pairs)) {
          expect(ratio).toBeGreaterThanOrEqual(TEXT);
          // The design recorded each from its renders to three places; a changed colour moves
          // the ratio far more than that.
          expect(
            Math.abs(ratio - box.minContrast[state as keyof typeof pairs]),
          ).toBeLessThan(0.002);
        }
        // Allow once, the sent bubble, the selected row.
        expect(contrast(paint.arrow, paint.textFill)).toBeGreaterThanOrEqual(
          TEXT,
        );
        expect(contrast(ink, paint.message)).toBeGreaterThanOrEqual(TEXT);
        expect(contrast(ink, paint.selected)).toBeGreaterThanOrEqual(TEXT);
        // A quick reply's outline against the message box where it sits, solid or raised glass.
        for (const panel of [ADDED["composer-face"], ADDED["glass-base"]])
          expect(
            contrast(box.choiceEdge, panel?.[mode] as string),
          ).toBeGreaterThanOrEqual(EDGE);
        // The unread dot and needs-you mark, on the page and on the Bot rail.
        for (const ground of [SURFACES.background, SURFACES.sidebar])
          expect(
            contrast(paint.badge, ground?.[mode] as string),
          ).toBeGreaterThanOrEqual(EDGE);
      });
    }
  }
});

describe("a Bot's finish", () => {
  test("every orb palette a seed can pick is a finish of the same name", () => {
    const names: readonly string[] = FINISH_NAMES;
    for (const palette of ORB_PALETTES) expect(names).toContain(palette.name);
  });

  test("a Bot nobody chose for keeps its seed's family and tilt", () => {
    for (const seed of ["general-assistant", "agent_1", "agent_2", "x"]) {
      const drawn = botFinish(seed, null);
      expect<string>(drawn.finish.name).toBe(orbPalette(seed).name);
      expect(drawn.tilt).toBe(orbLook(seed).tilt);
      expect(drawn.chosen).toBe(false);
    }
  });

  test("a saved finish wins, and a name this app doesn't know falls back without loss", () => {
    expect(botFinish("agent_1", "gold")).toMatchObject({
      finish: { name: "gold" },
      chosen: true,
    });
    const unknown = botFinish("agent_1", "aurora");
    expect<string>(unknown.finish.name).toBe(orbPalette("agent_1").name);
    expect(unknown.chosen).toBe(false);
  });
});

test("the page paints every finish, light and dark, only under the new design", () => {
  const css = readFileSync(
    resolve(import.meta.dir, "../src/redesign.css"),
    "utf8",
  );
  for (const name of FINISH_NAMES) {
    const blocks = css
      .split("}")
      .filter((block) => block.includes(`[data-finish="${name}"]`));
    expect(blocks).toHaveLength(2);
    for (const block of blocks) {
      expect(block).toContain("[data-redesign]");
      expect(block).toContain("--bot-ready:");
    }
  }
});

test("every name the new design adds means something outside it too", () => {
  const css = readFileSync(
    resolve(import.meta.dir, "../src/redesign.css"),
    "utf8",
  );
  const outside = css.slice(css.indexOf(":root {"), css.indexOf("}"));
  const missing = Object.keys(ADDED).filter(
    (name) => !outside.includes(`  --${name}:`),
  );
  expect(missing).toEqual([]);
});
