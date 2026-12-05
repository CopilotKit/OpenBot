import { describe, expect, test } from "bun:test";

/**
 * Run by scripts/flaky-tests.test.ts through `bun scripts/flaky-tests.ts run -- bun test --retry=1`,
 * never by the suite (no `.test.` in its name). A retry runs in the same process, so the count of
 * goes carries over from the first to the second.
 */
let goes = 0;

describe("a flaky group", () => {
  test("fails once, then passes", () => {
    goes += 1;
    expect(goes).toBeGreaterThan(1);
  });

  test("passes every time", () => {
    expect(1 + 1).toBe(2);
  });
});
