import { expect, test } from "bun:test";

/**
 * A date bomb, on purpose: a date five days out (DATE_BOMB_DUE, set by scripts/date-bomb.test.ts
 * from the real clock) judged against the clock this process reads. It passes today and fails once
 * five days have passed, so it passes with the clock unmoved and fails with it moved 7 days.
 */
test("an offer due in five days is still open", () => {
  const due = Date.parse(process.env.DATE_BOMB_DUE ?? "");
  expect(Number.isFinite(due)).toBe(true);
  expect(Date.now()).toBeLessThan(due);
});
