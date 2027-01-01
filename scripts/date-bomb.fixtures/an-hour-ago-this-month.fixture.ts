import { expect, test } from "bun:test";

/**
 * Run by scripts/date-bomb.test.ts: a test that takes an hour ago to be in this month, as a billing
 * report's test did, red for the first hour of 1 January 2027. Not named `*.test.ts`, so no suite
 * picks it up.
 */
test("something that began an hour ago is counted in this month", () => {
  const began = new Date(Date.now() - 3_600_000).toISOString().slice(0, 7);
  expect(began).toBe(new Date().toISOString().slice(0, 7));
});
