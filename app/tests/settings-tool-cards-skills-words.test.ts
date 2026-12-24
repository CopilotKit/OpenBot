import { expect, test } from "bun:test";
import { approvalPhrase } from "@openbot/shared/tool-name";

/**
 * What an approval for a skills, learned skills or memory change asks, in a person's words. Without
 * its own words the card read the tool's name and then the app's: "Manage skills on OpenBot
 * settings", "Review learned skills on OpenBot settings", "Manage memory on OpenBot settings".
 */
const asks = (tool: string, args?: unknown, target?: unknown) =>
  approvalPhrase({
    toolRef: `openbot-settings/${tool}`,
    scope: "openbot-settings",
    ...(args === undefined ? {} : { args }),
    ...(target === undefined ? {} : { target }),
  });

test("a change to a skill says which, and on which Bot", () => {
  const onScout = { change: { bot: { id: "bot-scout", name: "Scout" } } };
  expect(
    asks("manage_skills", { action: "give_to_bot", skill: "weekly" }, onScout),
  ).toBe("give Scout a skill");
  expect(
    asks(
      "manage_skills",
      { action: "take_from_bot", skill: "weekly" },
      onScout,
    ),
  ).toBe("take a skill from Scout");
  expect(asks("manage_skills", { action: "give_to_bot" })).toBe(
    "give a Bot a skill",
  );
  expect(asks("manage_skills", { action: "delete", skill: "weekly" })).toBe(
    "delete a skill",
  );
  expect(asks("manage_skills", { action: "save_for_everyone" })).toBe(
    "write a skill for everyone",
  );
  expect(asks("manage_skills", { action: "set_bots" })).toBe(
    "choose which Bots offer a skill",
  );
});

test("a learned skill's review and a memory change say what they do", () => {
  expect(
    asks("review_learned_skills", { scope: "mine", action: "approve" }),
  ).toBe("approve and publish a learned skill");
  expect(
    asks("review_learned_skills", {
      scope: "organization",
      action: "approve_sharing",
    }),
  ).toBe("share a skill with every Bot");
  expect(
    asks("review_learned_skills", {
      scope: "organization",
      action: "turn_on_learning",
    }),
  ).toBe("turn on automatic learning");
  expect(asks("manage_memory", { action: "update" })).toBe("change a memory");
  expect(asks("manage_memory", { action: "turn_off" })).toBe(
    "turn off a memory",
  );
  expect(
    asks(
      "manage_memory",
      { action: "add_source" },
      { change: { bot: { id: "bot-scout", name: "Scout" } } },
    ),
  ).toBe("let Scout learn from a connector");
});
