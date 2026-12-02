import { describe, expect, test } from "bun:test";
import { botMark, MARK_COLORS, MARK_SHAPES } from "../src/lib/bot-mark";

/*
 * A Bot's mark comes from its seed (`avatarSeed`, the Bot's id by default), never its name, so
 * renaming a Bot keeps its mark. Shape and color together tell Bots apart at sidebar size.
 */

const SEEDS = [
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

const key = (seed: string) => {
  const { shape, color } = botMark(seed);
  return `${shape} ${color}`;
};

describe("botMark", () => {
  test("the same seed always gives the same mark", () => {
    for (const seed of SEEDS) expect(botMark(seed)).toEqual(botMark(seed));
  });

  test("every mark is one of the shapes, in one of the chart colors", () => {
    for (const seed of SEEDS) {
      const { shape, color } = botMark(seed);
      expect(MARK_SHAPES).toContain(shape);
      expect(MARK_COLORS).toContain(color);
    }
  });

  test("a roster of nine Bots draws nine different marks, in at least four shapes", () => {
    expect(new Set(SEEDS.map(key)).size).toBe(SEEDS.length);
    expect(
      new Set(SEEDS.map((seed) => botMark(seed).shape)).size,
    ).toBeGreaterThanOrEqual(4);
  });

  test("the two starter Bots never share a shape", () => {
    expect(botMark("general-assistant").shape).not.toBe(
      botMark("personal-assistant").shape,
    );
  });

  test("generated Bot ids spread across every shape and color", () => {
    const ids = Array.from(
      { length: 400 },
      (_, n) =>
        `agent_${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`,
    );
    expect(new Set(ids.map((id) => botMark(id).shape)).size).toBe(
      MARK_SHAPES.length,
    );
    expect(new Set(ids.map((id) => botMark(id).color)).size).toBe(
      MARK_COLORS.length,
    );
  });

  test("no seed gets the first mark", () => {
    expect(botMark("")).toEqual({ shape: MARK_SHAPES[0], color: 1 });
  });
});
