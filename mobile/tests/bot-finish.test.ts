/**
 * A Bot is drawn in the same finish on the phone as on the web app, in the new design: the same saved finish wins, the
 * same seed gives the same finish and tilt, and a saved name neither app knows falls back to the seed's on both.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { botFinish as webBotFinish } from "../../app/src/lib/finish";
import {
  botFinish,
  finishOf,
  finishPaint,
  neutralFinishPaint,
} from "../src/bot-finish";
import { FINISH_NAMES, FINISHES, finishNamed } from "../src/finishes";
import { ORB_PALETTES } from "../src/orb-palette";
import { REDESIGN_PALETTE } from "../src/redesign-palette";
import { scheme } from "../src/scheme";

/** Seeds as the server gives them: the starters, generated Bot ids, and seeds people set. */
const SEEDS = [
  "general-assistant",
  "personal-assistant",
  "",
  "agent_0c5f1f8e-6c2a-4a2b-9d7e-1f2a3b4c5d6e",
  "agent_9b0e2d44-11aa-4c3b-8e7f-abcdefabcdef",
  "agent_00000000-0000-4000-8000-000000000000",
  "research",
  "Sales Ops",
  "écrivain",
  ...Array.from({ length: 200 }, (_, n) => `agent_seed-${n}`),
];

test("every palette a seed can pick has a finish of its name", () => {
  for (const palette of ORB_PALETTES)
    expect(finishNamed(palette.name)).toBeDefined();
});

test("the same seed gives the same finish as the web app", () => {
  for (const seed of SEEDS) {
    const phone = botFinish(seed);
    const web = webBotFinish(seed);
    expect([seed, phone.finish.name, phone.chosen]).toEqual([
      seed,
      web.finish.name,
      web.chosen,
    ]);
  }
});

test("a saved finish wins, on both", () => {
  for (const name of FINISH_NAMES) {
    const phone = botFinish("agent_seed-1", name);
    const web = webBotFinish("agent_seed-1", name);
    expect(phone.finish.name).toBe(name);
    expect(phone.chosen).toBe(true);
    expect(web.finish.name).toBe(name);
  }
});

test("a saved name this app doesn't know is drawn as the seed's finish, never as another", () => {
  const phone = finishOf({
    id: "agent_1",
    avatarSeed: "agent_seed-7",
    finish: "aurora",
  });
  expect(phone?.chosen).toBe(false);
  expect(phone?.finish.name).toBe(botFinish("agent_seed-7").finish.name);
});

/*
 * Found in review: a Bot with no record here was painted from its id, a colour it doesn't have, which
 * then changed once its record arrived. It has no finish, and is painted in the plain tokens the web
 * app's neutral orb is drawn in: never a finish, since a metal or a colour reads as one somebody chose.
 */
test("a Bot with no seed is painted neutral, in the web's neutral orb's tokens, never from its id", () => {
  for (const id of SEEDS)
    expect([id, finishOf({ id, avatarSeed: "" })]).toEqual([id, null]);
  // A finish it saved still wins.
  expect(finishOf({ id: "agent_1", finish: "gold" })?.finish.name).toBe("gold");

  // The web app's neutral orb: muted, a border ring, and muted-foreground for its colour.
  const web = readFileSync(
    new URL("../../app/src/components/agents/bot-orb.tsx", import.meta.url),
    "utf8",
  );
  const orb = web.slice(web.indexOf("function NeutralBotOrb"));
  expect(orb).toContain("bg-muted ring-1 ring-border");
  expect(orb).toContain('"--bot-orb-color": "var(--muted-foreground)"');

  for (const which of ["light", "dark"] as const) {
    const token = { ...scheme[which], ...REDESIGN_PALETTE[which] };
    const paint = finishPaint(null, which);
    expect(paint).toBe(neutralFinishPaint(which));
    expect([
      which,
      paint.sphere.from,
      paint.sphere.rim,
      paint.accent,
      paint.badge,
      paint.textFill,
      paint.arrow,
      paint.message,
      paint.selected,
      paint.composer.idleFill,
      paint.composer.idleInk,
      paint.composer.readyFill,
      paint.composer.readyInk,
      paint.composer.choiceEdge,
    ]).toEqual([
      which,
      token.muted,
      token.border,
      token["muted-foreground"],
      token["muted-foreground"],
      token.primary,
      token["primary-foreground"],
      token.muted,
      token.accent,
      token.muted,
      token["muted-foreground"],
      token.primary,
      token["primary-foreground"],
      token.border,
    ]);
    // No finish is painted like it: it never reads as one somebody chose.
    for (const finish of FINISHES)
      expect([finish.name, finish[which].accent]).not.toEqual([
        finish.name,
        paint.accent,
      ]);
    // Send stays readable on it.
    expect(paint.composer.minContrast.ready).toBeGreaterThanOrEqual(4.5);
  }
});

test("dark paints are used only for the dark scheme", () => {
  const { finish } = botFinish("agent_seed-2", "cobalt");
  expect(finishPaint(finish, "dark")).toBe(finish.dark);
  expect(finishPaint(finish, "light")).toBe(finish.light);
  expect(finishPaint(finish, null)).toBe(finish.light);
});
