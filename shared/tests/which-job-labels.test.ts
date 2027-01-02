import { describe, expect, test } from "bun:test";
import { WHICH_JOB_LABEL_MAX, whichJobLabels } from "../orchestration";

/**
 * The labels a person picks a task by when the Bot asks which one they meant. The answer is the label
 * exactly as offered, and the server takes an option of at most 120 characters, so every label names
 * one task and none is longer: a title past the limit was refused, and two that only differed past
 * the cut named the same task twice.
 */
describe("which task the person meant: the labels", () => {
  test("are the tasks' titles, numbered where two read the same", () => {
    expect(
      whichJobLabels([
        "Signup flow review",
        "Billing page review",
        "signup flow review",
        "  ",
      ]),
    ).toEqual([
      "Signup flow review",
      "Billing page review",
      "signup flow review (2)",
      "Task",
    ]);
  });

  test("are never longer than the server takes, and stay apart once cut", () => {
    const long = `Review ${"the onboarding emails and their translations ".repeat(4)}`;
    const labels = whichJobLabels([`${long}for Spain`, `${long}for France`]);
    for (const label of labels)
      expect(label.length).toBeLessThanOrEqual(WHICH_JOB_LABEL_MAX);
    expect(labels[0]?.endsWith("…")).toBe(true);
    expect(labels[1]?.endsWith("… (2)")).toBe(true);
    expect(new Set(labels).size).toBe(2);
  });

  test("cut whole characters only", () => {
    const [label] = whichJobLabels(["📊".repeat(100)]);
    expect(label?.length).toBeLessThanOrEqual(WHICH_JOB_LABEL_MAX);
    // No half of a surrogate pair left before the ellipsis.
    expect(label?.slice(0, -1)).toBe("📊".repeat(59));
  });
});
