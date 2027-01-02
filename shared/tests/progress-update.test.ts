import { expect, test } from "bun:test";
import real from "../fixtures/progress-updates-real.json";
import { isProgressLine, isWorkingPhase } from "../progress-update";
import rule from "../progress-update-rule.json";

/*
 * Every progress update a model really wrote, as the person would or would not be shown it: a
 * summarizer's talk about its own input, or its refusal, is dropped (found in dogfooding, 16 Dec 2026,
 * shown as a Bot's answer); a line about the work is kept. The Python engines read the same rule
 * against the same lines (agent-claude-sdk/tests/test_progress_update_rule.py).
 */
test.each(real.lines.map((line) => [line.expect, line.text] as const))(
  "%s: %s",
  (expected, text) => {
    expect(isProgressLine(text) ? "keep" : "drop").toBe(expected);
  },
);

test("an update with nothing to say is not a line", () => {
  expect(isProgressLine("")).toBe(false);
  expect(isProgressLine("  \n ")).toBe(false);
});

test("a refusal said as the line is dropped", () => {
  expect(isProgressLine("I'm sorry, but I can't help with that.")).toBe(false);
  expect(isProgressLine("I can’t summarize this content.")).toBe(false);
  // A line that only mentions sorry or help later on is work.
  expect(isProgressLine("Found the help article; reading it next.")).toBe(true);
});

/*
 * A message GPT marks as commentary is a line about the work, shown as one; a final answer, or words
 * with no mark, are the answer. The line is one a GPT Bot's reply opened with in real use.
 */
test("a commentary line is a progress line, and only commentary is", () => {
  const line =
    "The pricing thread changed course: the team skipped the proposed A/B test. I'll separate decisions like that from updates that don't identify who approved them.";
  expect(isWorkingPhase("commentary")).toBe(true);
  expect(isProgressLine(line)).toBe(true);
  for (const phase of ["final_answer", null, undefined, "", "Commentary"])
    expect(isWorkingPhase(phase)).toBe(false);
});

test("the rule's patterns each say why", () => {
  for (const entry of rule.drop) expect(entry.why.length).toBeGreaterThan(0);
});
