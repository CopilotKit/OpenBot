/**
 * The Bots tab's folded Hidden section in the new design: which Bots it draws, held on what the server really answers
 * (listBots with hidden=true beside getChiefOfStaff's record), and that the tab mounts it at the foot of its list.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HIDDEN_BOTS_WORDS as WEB } from "../../shared/bot-list-words";
import { coordinatorBotIds, hiddenListedBots } from "../src/coordinator";
import { HIDDEN_BOTS_WORDS as PHONE } from "../src/shared-copy/bot-list-words";

const CHIEF = "agent_1f0c9a7e-5b2d-4e8f-9a1b-2c3d4e5f6a7b";

/** listBots hidden=true: the Bots the person hid, the coordinator's among them from before the new design. */
const HIDDEN = [
  { id: "agent_old", name: "Old helper", hidden: true },
  { id: CHIEF, name: "Chief of Staff", hidden: true },
  { id: "agent_travel", name: "Travel", hidden: true },
];

describe("the Bots the Hidden section draws", () => {
  test("every Bot the person hid, in the server's order", () => {
    expect(
      hiddenListedBots(HIDDEN, false, new Set()).map((bot) => bot.id),
    ).toEqual(["agent_old", CHIEF, "agent_travel"]);
  });

  test("in the new design, never the coordinator's Bot, which no list draws, so Show can't bring back a Bot that won't appear", () => {
    const coordinator = coordinatorBotIds({
      botId: CHIEF,
      builtIn: true,
      builtInBotId: CHIEF,
    } as Parameters<typeof coordinatorBotIds>[0]);
    expect(
      hiddenListedBots(HIDDEN, true, coordinator).map((bot) => bot.id),
    ).toEqual(["agent_old", "agent_travel"]);
  });

  test("an older server that ignores hidden=true answers every Bot; only the ones it marks hidden are drawn, never a Bot twice", () => {
    const everyBot = [
      { id: "agent_research", name: "Research", hidden: false },
      { id: "agent_old", name: "Old helper", hidden: true },
    ];
    expect(
      hiddenListedBots(everyBot, true, new Set()).map((bot) => bot.id),
    ).toEqual(["agent_old"]);
    expect(hiddenListedBots(undefined, true, new Set())).toEqual([]);
  });
});

test("the phone says the web app's words for the section, from the one copy in shared/", () => {
  expect(PHONE.heading(2)).toBe(WEB.heading(2));
  expect(PHONE.show).toBe(WEB.show);
  expect(PHONE.showBot("Travel")).toBe(WEB.showBot("Travel"));
});

test("the new design's Bots tab mounts the Hidden section at the foot of its list", () => {
  const source = readFileSync(
    join(import.meta.dir, "..", "src", "personal-order", "bots-screen.tsx"),
    "utf8",
  );
  expect(source).toContain("useHiddenBots(");
  expect(source).toMatch(/footer=\{[\s\S]*<HiddenBots/);
});
