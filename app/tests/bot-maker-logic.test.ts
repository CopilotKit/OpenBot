import { expect, test } from "bun:test";
import { BOT_TEMPLATES } from "@openbot/shared/bot-templates";
import { FINISHES } from "@openbot/tokens/finishes";
import { firstFreeFinish } from "@/components/bots/finish-picker";
import {
  aboutLine,
  copyName,
  NAME_MISSING,
  NAME_TAKEN,
  nameIssue,
  templateName,
  tidyName,
} from "@/lib/agents/new-bot";

/*
 * New Bot's rules on real names and the real template library: the rules both New Bot surfaces and
 * the server's template tool lean on, pinned here so a change to one can't quietly break another.
 */

const colours = FINISHES.filter((finish) => !finish.finish).map(
  (finish) => finish.name,
);

test("every template starts a Bot in one of the colour finishes, never Marble or a metal", () => {
  for (const template of BOT_TEMPLATES) {
    expect(colours).toContain(template.finish);
  }
});

test("a name is tidied, and refused when missing or already one of the person's, whatever its case", () => {
  const bots = [{ name: "Expense Review" }, { name: "Plan My Day" }];
  expect(tidyName("  Travel \t  Desk ")).toBe("Travel Desk");
  expect(nameIssue("   ", bots)).toBe(NAME_MISSING);
  expect(nameIssue(" expense   REVIEW ", bots)).toBe(NAME_TAKEN);
  expect(nameIssue("Expense Reviews", bots)).toBeUndefined();
});

test("a template's name and a copy's name are made free among the person's Bots", () => {
  const bots = [
    { name: "Plan My Day" },
    { name: "plan my day 2" },
    { name: "Expense Review copy" },
  ];
  expect(templateName("Deep Research", bots)).toBe("Deep Research");
  expect(templateName("Plan My Day", bots)).toBe("Plan My Day 3");
  expect(copyName("Expense Review", bots)).toBe("Expense Review copy 2");
  // A long name keeps its first 65 characters before " copy".
  const long = "A".repeat(80);
  expect(copyName(long, [])).toBe(`${"A".repeat(65)} copy`);
});

test("the first view's line is at most 150 characters", () => {
  expect(aboutLine("Short.")).toBe("Short.");
  const said = aboutLine("word ".repeat(60));
  expect(said.length).toBeLessThanOrEqual(150);
  expect(said.endsWith("…")).toBe(true);
});

test("a new Bot starts in the first colour none of the person's Bots uses, then round the colours", () => {
  expect(firstFreeFinish([])).toBe(colours[0] as (typeof colours)[number]);
  const taken = colours.slice(0, 3).map((name) => ({
    avatarSeed: name,
    finish: name,
  }));
  expect(firstFreeFinish(taken)).toBe(colours[3] as (typeof colours)[number]);
  const all = colours.map((name) => ({ avatarSeed: name, finish: name }));
  expect(firstFreeFinish(all)).toBe(
    colours[all.length % colours.length] as (typeof colours)[number],
  );
});
