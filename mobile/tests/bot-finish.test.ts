/**
 * A Bot is drawn in the same finish on the phone as on the web app, in the new design: the same saved finish wins, the
 * same seed gives the same finish and tilt, and a saved name neither app knows falls back to the seed's on both.
 */
import { expect, test } from "bun:test";
import { botFinish as webBotFinish } from "../../app/src/lib/finish";
import { botFinish, finishOf, finishPaint } from "../src/bot-finish";
import { FINISH_NAMES, finishNamed } from "../src/finishes";
import { ORB_PALETTES } from "../src/orb-palette";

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
  expect(phone.chosen).toBe(false);
  expect(phone.finish.name).toBe(botFinish("agent_seed-7").finish.name);
});

/*
 * Found in review: a Bot with no record here was painted from its id, a colour it doesn't have, which
 * then changed once its record arrived. It is silver, a neutral metal no seed picks.
 */
test("a Bot with no seed is painted neutral, never from its id", () => {
  for (const id of SEEDS) {
    const drawn = finishOf({ id, avatarSeed: "" });
    expect([id, drawn.finish.name, drawn.chosen]).toEqual([
      id,
      "silver",
      false,
    ]);
  }
  expect(ORB_PALETTES.map((palette) => palette.name)).not.toContain("silver");
  // A finish it saved still wins.
  expect(finishOf({ id: "agent_1", finish: "gold" }).finish.name).toBe("gold");
});

test("dark paints are used only for the dark scheme", () => {
  const { finish } = botFinish("agent_seed-2", "cobalt");
  expect(finishPaint(finish, "dark")).toBe(finish.dark);
  expect(finishPaint(finish, "light")).toBe(finish.light);
  expect(finishPaint(finish, null)).toBe(finish.light);
});
