import { expect, test } from "bun:test";

/** Run by scripts/flaky-tests.test.ts, never by the suite: a test that fails on every go. */
test("a broken test > fails every time", () => {
  expect("what it does").toBe("what it should do");
});
