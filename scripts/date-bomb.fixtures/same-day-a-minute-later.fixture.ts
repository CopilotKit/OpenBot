import { expect, test } from "bun:test";

/**
 * A midnight bomb, on purpose, in the shape of a test that went red at 00:01 UTC on 11 Dec 2026: a
 * start read off the real clock, a first warning a minute later, and an assertion that
 * a minute after that is still the same UTC day. It passes all day except when the run reads the
 * clock between 23:58 and 23:59, so a time-of-day leg at noon passes it and one at 23:58:30 fails it.
 */
test("a warning said once a UTC day is not said again a minute later", () => {
  const day = (at: number) => Math.floor(at / 86_400_000);
  const first = Date.now() + 60_000;
  expect(day(first + 60_000)).toBe(day(first));
});
