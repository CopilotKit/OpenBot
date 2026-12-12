import {
  afterAll,
  beforeAll,
  expect,
  jest,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";

/**
 * tests/support/each-test-starts-clean.ts, the preload every bunfig.toml lists: after every test the
 * environment, spies and the clock are back to what they were before it.
 *
 * Each test here finds everything clean, then leaves all of it changed, so whichever runs second, in
 * either order (the nightly shuffled run picks one), proves the first was put back:
 *
 *   bun test --seed=1 tests/support/each-test-starts-clean.test.ts
 *   bun test --seed=2 tests/support/each-test-starts-clean.test.ts
 */

const LEFT = "OPENBOT_TEST_LEFT_BEHIND";
const CHANGED = "OPENBOT_TEST_CHANGED";
const FILE_WIDE = "OPENBOT_TEST_FILE_WIDE";
const clock = { read: () => "real" };
// The wall clock's distance from the process's own as the file starts (a Date bomb time-of-day leg
// steps it a day forward before each file): only a time a test set moves it from here.
const step = process.env.DATE_BOMB_AT
  ? Date.now() - (performance.timeOrigin + performance.now())
  : 0;

beforeAll(() => {
  process.env[CHANGED] = "as the file set it";
  process.env[FILE_WIDE] = "for every test of the file";
});
afterAll(() => {
  delete process.env[CHANGED];
  delete process.env[FILE_WIDE];
});

function findsCleanThenLeavesEverythingChanged() {
  // Clean: nothing the other test left, and what the file set for all its tests still set.
  expect(process.env[LEFT]).toBeUndefined();
  expect(process.env[CHANGED]).toBe("as the file set it");
  expect(process.env[FILE_WIDE]).toBe("for every test of the file");
  expect(clock.read()).toBe("real");
  expect(jest.isFakeTimers()).toBe(false);
  expect(
    Math.abs(Date.now() - (performance.timeOrigin + performance.now()) - step),
  ).toBeLessThan(1_000);

  // Left changed, and never put back here.
  process.env[LEFT] = "set by a test";
  process.env[CHANGED] = "changed by a test";
  delete process.env[FILE_WIDE];
  spyOn(clock, "read").mockReturnValue("spied");
  expect(clock.read()).toBe("spied");
  setSystemTime(new Date("2001-02-03T04:05:06Z"));
  jest.useFakeTimers();
  expect(jest.isFakeTimers()).toBe(true);
}

test("a test finds the environment, spies and clock as they were, and leaves them changed", () => {
  findsCleanThenLeavesEverythingChanged();
});

test("and so does the next, whatever the one before it left", () => {
  findsCleanThenLeavesEverythingChanged();
});
