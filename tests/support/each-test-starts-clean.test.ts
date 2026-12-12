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

beforeAll(() => {
  process.env[CHANGED] = "as the file set it";
  process.env[FILE_WIDE] = "for every test of the file";
});
afterAll(() => {
  delete process.env[CHANGED];
  delete process.env[FILE_WIDE];
});

/** The time the other test leaves the clock at, far from any day a run or a Date bomb leg is on. */
const LEFT_AT = new Date("2001-02-03T04:05:06Z");

async function findsCleanThenLeavesEverythingChanged() {
  // Clean: nothing the other test left, and what the file set for all its tests still set.
  expect(process.env[LEFT]).toBeUndefined();
  expect(process.env[CHANGED]).toBe("as the file set it");
  expect(process.env[FILE_WIDE]).toBe("for every test of the file");
  expect(clock.read()).toBe("real");
  expect(jest.isFakeTimers()).toBe(false);
  // The process's own clock: not the time the other test set, and running, not pinned. Read off
  // this clock alone, so it holds at any time of day, on a Date bomb leg's moved clock too.
  expect(new Date().getUTCFullYear()).not.toBe(LEFT_AT.getUTCFullYear());
  const before = Date.now();
  await Bun.sleep(5);
  expect(Date.now()).toBeGreaterThan(before);

  // Left changed, and never put back here.
  process.env[LEFT] = "set by a test";
  process.env[CHANGED] = "changed by a test";
  delete process.env[FILE_WIDE];
  spyOn(clock, "read").mockReturnValue("spied");
  expect(clock.read()).toBe("spied");
  jest.useFakeTimers();
  setSystemTime(LEFT_AT);
  expect(jest.isFakeTimers()).toBe(true);
  expect(Date.now()).toBe(LEFT_AT.getTime());
}

test("a test finds the environment, spies and clock as they were, and leaves them changed", async () => {
  await findsCleanThenLeavesEverythingChanged();
});

test("and so does the next, whatever the one before it left", async () => {
  await findsCleanThenLeavesEverythingChanged();
});

// A time pinned with the real timers on, as most tests here pin one, is taken away too.
test("a time pinned without fake timers is taken away after its test", () => {
  setSystemTime(LEFT_AT);
  expect(Date.now()).toBe(LEFT_AT.getTime());
});
test("so the next test is on the process's own clock again", () => {
  expect(new Date().getUTCFullYear()).not.toBe(LEFT_AT.getUTCFullYear());
});
