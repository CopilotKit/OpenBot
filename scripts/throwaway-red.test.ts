import { expect, test } from "bun:test";

// Throwaway: fails on purpose, to prove a failure stops the pull request's other checks.
test("fails on purpose", () => {
  expect(1).toBe(2);
});
