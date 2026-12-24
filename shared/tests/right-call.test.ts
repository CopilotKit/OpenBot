import { expect, test } from "bun:test";
import {
  foundCallLine,
  heldToolNamed,
  rightCallFor,
  wrongDoorAnswer,
} from "../right-call";

/*
 * A found call that didn't fit is answered with the call written out whole, which the Bot copies and
 * fills in: the exact name, and the arguments as JSON text, a placeholder for each value it left out.
 * The line reads back as JSON after `call_found_tool `, with the arguments parsing as the object the
 * Bot sends.
 */
test("a found call is written out whole, and reads back as the call it stands for", () => {
  const args = '{"variety":"Moonglow tomato","packets":"<packets: integer>"}';
  const line = foundCallLine("fernhill-seed-shop__place_seed_order", args);
  expect(line).toStartWith("call_found_tool {");
  const call = JSON.parse(line.slice("call_found_tool ".length));
  expect(call).toEqual({
    name: "fernhill-seed-shop__place_seed_order",
    arguments: args,
  });
  expect(JSON.parse(call.arguments).variety).toBe("Moonglow tomato");
  // Given the arguments, the right call is that line, not a description of one.
  const told = rightCallFor("fernhill-seed-shop__place_seed_order", {
    inFront: false,
    args,
  });
  expect(told.split("\n").at(-1)).toBe(line);
  // A tool in front of the Bot is still called by name.
  expect(rightCallFor("openbot_web_fetch", { inFront: true, args })).toBe(
    "Call openbot_web_fetch directly, with the arguments its definition gives.",
  );
});

/*
 * A Bot that names a tool it holds at the wrong door is told the tool and the call that reaches it.
 *
 * The names below are the ones a live stock Pydantic AI Bot (gpt-4o-mini) gave the skill tools for
 * the seed shop's stock tool, after the person answered its question: told only "there is no skill
 * called that, call list_skills", it listed skills and asked the person again (0 of 5 live replays);
 * told this, it searched with the exact `select:` (5 of 5).
 */

const HELD = [
  "mcp__fernhill-seed-shop__look_up_seed_stock",
  "mcp__fernhill-seed-shop__place_seed_order",
  "mcp__fernhill-orders__look_up_order",
  "mcp__routines__list_routines",
  "mcp__crm-a__search_contacts",
  "mcp__crm-b__search_contacts",
  "openbot_web_fetch",
];

test("every name a Bot gave a held tool reaches it", () => {
  for (const asked of [
    // read_skill's slug, as the Bot wrote it: the endpoint's name, without `mcp__`.
    "fernhill-seed-shop__look_up_seed_stock",
    // openbot_load_skill's skill: the action alone.
    "look_up_seed_stock",
    // The whole name, as the holdings list it.
    "mcp__fernhill-seed-shop__look_up_seed_stock",
    // The app joined to the action another way, case aside.
    "fernhill-seed-shop/LOOK_UP_SEED_STOCK",
    "  look_up_seed_stock ",
  ])
    expect(heldToolNamed(asked, HELD)).toBe(
      "mcp__fernhill-seed-shop__look_up_seed_stock",
    );
  expect(heldToolNamed("Fernhill Orders.look_up_order", HELD)).toBe(
    "mcp__fernhill-orders__look_up_order",
  );
  expect(heldToolNamed("openbot_web_fetch", HELD)).toBe("openbot_web_fetch");
});

test("a name no tool answers to, or two do, is never guessed", () => {
  // An action two apps share.
  expect(heldToolNamed("search_contacts", HELD)).toBeUndefined();
  // A skill's name, and nothing at all.
  expect(heldToolNamed("find-a-document", HELD)).toBeUndefined();
  expect(heldToolNamed("", HELD)).toBeUndefined();
  expect(heldToolNamed("look_up", HELD)).toBeUndefined();
});

test("the answer names the tool and the exact search that loads it", () => {
  const answer = wrongDoorAnswer({
    asked: "fernhill-seed-shop__look_up_seed_stock",
    tool: "mcp__fernhill-seed-shop__look_up_seed_stock",
    door: "a skill",
  });
  expect(answer).toContain("is not a skill");
  expect(answer).toContain(
    'search_tools with "select:mcp__fernhill-seed-shop__look_up_seed_stock"',
  );
  expect(answer).toContain("call_found_tool");
  // A tool in front of the Bot is called by name; one waiting is loaded first.
  expect(rightCallFor("openbot_web_fetch", { inFront: true })).toBe(
    "Call openbot_web_fetch directly, with the arguments its definition gives.",
  );
  expect(
    rightCallFor("mcp__routines__list_routines", { inFront: false }),
  ).toContain('"select:mcp__routines__list_routines"');
  // On a provider's own search, its search is named instead.
  expect(
    rightCallFor("mcp__routines__list_routines", {
      inFront: false,
      search: "tool_search",
    }),
  ).toContain("with tool_search");
});
