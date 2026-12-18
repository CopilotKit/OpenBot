/**
 * A short task is never told to keep a plan (harness round, decision 1, 15 Dec 2026).
 *
 * The plan tool's description is the one place any Bot is told when to keep the checklist: the
 * server offers it to every Bot it runs and to every Bot connected over AG-UI, and no prompt or
 * reminder says it again (plan-reminder.ts). It said "Use it only for a job of three or more
 * distinct steps", so a task as short as finding an email, replying and posting a note was told to
 * plan. Claude Code leaves its task tools out on current models; Codex made its plan opt-in. The
 * words are what is under test here: they are what the model reads.
 */
import { describe, expect, test } from "bun:test";
import { UPDATE_PLAN_TOOL_DESCRIPTION } from "../plan";

/** Every "N or more" the description sets as when to plan, as a number. */
function thresholds(text: string): number[] {
  const words: Record<string, number> = {
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
  };
  return [...text.matchAll(/\b(\d+|two|three|four|five|six) or more\b/gi)].map(
    ([, n = ""]) => words[n.toLowerCase()] ?? Number(n),
  );
}

describe("the plan tool every Bot is offered", () => {
  test("sets no threshold a short task of two or three steps meets", () => {
    const set = thresholds(UPDATE_PLAN_TOOL_DESCRIPTION);
    expect(set.length).toBeGreaterThan(0);
    for (const n of set) expect(n).toBeGreaterThanOrEqual(4);
  });

  test("says a task of a few steps, across several apps or not, gets no plan, before saying when to plan", () => {
    const text = UPDATE_PLAN_TOOL_DESCRIPTION;
    const never = text.search(/never use it for[^.]*few steps/i);
    const when = text.search(/use it only for/i);
    expect(never).toBeGreaterThan(-1);
    expect(text).toMatch(/even across several apps/i);
    expect(when).toBeGreaterThan(never);
  });
});
