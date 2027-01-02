import { expect, test } from "bun:test";
import { goalStartsNote } from "@/lib/planning/goal-rules";

/**
 * A goal's Starts note in the plan panel, as the design's goal view says it. The view's own cases
 * (nothing, a schedule, a trigger) are drawn in planning-panel.test.tsx; this holds the rest: an app
 * event is a start too, and a paused or completed goal says why its starts won't start it.
 */
const WHEN_ASKED = "Run this goal when you ask, or add a start.";

test("only a goal with no start at all runs when asked", () => {
  expect(goalStartsNote("active", false)).toEqual({
    shown: true,
    note: WHEN_ASKED,
  });
  // Any start (a schedule, an app event or a trigger): nothing to add over its rows.
  expect(goalStartsNote("active", true)).toEqual({ shown: true, note: null });
  // Not known yet: nothing claimed.
  expect(goalStartsNote("active", undefined)).toEqual({
    shown: true,
    note: null,
  });
});

test("a paused or completed goal says why its starts won't start it", () => {
  for (const has of [true, false, undefined])
    expect(goalStartsNote("paused", has)).toEqual({
      shown: true,
      note: "Resume the goal to use these starts.",
    });
  expect(goalStartsNote("completed", true)).toEqual({
    shown: true,
    note: "This goal is complete.",
  });
  // A completed goal with no start has no Starts at all.
  expect(goalStartsNote("completed", false).shown).toBe(false);
});
