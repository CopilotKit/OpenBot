/**
 * EVERY TEST STARTS WHERE THE ONE BEFORE IT STARTED, whatever that test did. The nightly shuffled run
 * (.github/workflows/shuffled-tests.yml) runs the suite in a random order, and its first night found
 * 22 tests that passed only in the order they were written: each read something a test before it
 * changed and did not put back. This puts back, after every test of every file, the three things a
 * test can change for the whole process that bun does not:
 *
 * - THE ENVIRONMENT. `process.env` as it was before the test (and its `beforeEach`) ran: a variable the
 *   test set is removed, one it changed or removed is put back. What a file sets at its top or in its
 *   `beforeAll` is part of "before", so it holds for each of the file's tests. Vitest's `unstubEnvs`
 *   (vitest.dev/config/unstubenvs) does the same for `vi.stubEnv`.
 * - SPIES. `mock.restore()`, as bun's mock docs advise ("in your test preload script", bun.com/docs/test/mocks),
 *   and as Jest's and Vitest's `restoreMocks` do before each test (jestjs.io/docs/configuration#restoremocks-boolean):
 *   every `spyOn` goes back to the real function. So a spy is made in `beforeEach` or in the test, never
 *   at a file's top or in its `beforeAll`, where only the first test would get it. Module mocks
 *   (`mock.module`) are not touched: bun cannot take them back.
 * - THE CLOCK. Fake timers a test turned on are turned off (`jest.useRealTimers()`), and a time it set
 *   (`setSystemTime`) is taken away (`setSystemTime()`), as bun does itself only at the end of a file
 *   (bun.com/docs/test/time). Fake timers a file turned on in its `beforeAll` are left on, with
 *   the time they keep.
 *
 * Its hooks run before each file's own `beforeEach` and after its own `afterEach`, so a file's own
 * clean-up still runs first.
 *
 * tests/support/each-test-starts-clean.test.ts holds this to it, and tests/bunfig-preload.test.ts
 * keeps it in every bunfig.toml's list.
 */
import { afterEach, beforeEach, jest, mock, setSystemTime } from "bun:test";

let environment: Record<string, string | undefined> = {};
let fakeTimersBefore = false;

beforeEach(() => {
  environment = { ...process.env };
  fakeTimersBefore = jest.isFakeTimers();
});

afterEach(() => {
  for (const name of Object.keys(process.env))
    if (!(name in environment)) delete process.env[name];
  for (const [name, value] of Object.entries(environment))
    if (process.env[name] !== value) process.env[name] = value;

  mock.restore();

  /*
   * The clock goes back to the process's own, which is the machine's (or, on a Date bomb leg,
   * libfaketime's moved one: scripts/date-bomb-time-of-day.ts). Taken from nothing but bun's own
   * state, never compared with another clock: the Date bomb's legs move this one by days, or to a
   * second before midnight, and a comparison read that as a time a test had set.
   */
  if (!fakeTimersBefore) {
    if (jest.isFakeTimers()) jest.useRealTimers();
    setSystemTime();
  }
});
