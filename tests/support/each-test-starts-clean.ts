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
 *   (`setSystemTime`) is taken away, as bun does itself only at the end of a file
 *   (bun.com/docs/test/time). Ones a file turned on in its `beforeAll` are left on.
 *
 * Its hooks run before each file's own `beforeEach` and after its own `afterEach`, so a file's own
 * clean-up still runs first.
 *
 * tests/support/each-test-starts-clean.test.ts holds this to it, and tests/bunfig-preload.test.ts
 * keeps it in every bunfig.toml's list.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  jest,
  mock,
  setSystemTime,
} from "bun:test";

/** How far the clock may be from the real one before it is taken for a time a test set. */
const CLOCK_SLACK_MS = 1_000;

/**
 * The wall clock's distance from the process's own (its start, and the monotonic clock since), as
 * the file starts: a step of the wall clock between files is not a time a test set. A Date bomb
 * time-of-day leg steps it a day forward before each file (scripts/date-bomb-time-of-day.ts), as
 * NTP or a machine waking from sleep steps it in life. Read in a hook, so after every preload has
 * run, that leg's included; and only on such a leg, so a time a file set at its top is never taken
 * for the real clock anywhere else.
 */
let step = 0;
beforeAll(() => {
  if (process.env.DATE_BOMB_AT)
    step = Date.now() - (performance.timeOrigin + performance.now());
});

const realNow = () => performance.timeOrigin + performance.now() + step;
const clockWasSet = () => Math.abs(Date.now() - realNow()) > CLOCK_SLACK_MS;

let environment: Record<string, string | undefined> = {};
let fakeTimersBefore = false;
let clockSetBefore = false;

beforeEach(() => {
  environment = { ...process.env };
  fakeTimersBefore = jest.isFakeTimers();
  clockSetBefore = !fakeTimersBefore && clockWasSet();
});

afterEach(() => {
  for (const name of Object.keys(process.env))
    if (!(name in environment)) delete process.env[name];
  for (const [name, value] of Object.entries(environment))
    if (process.env[name] !== value) process.env[name] = value;

  mock.restore();

  if (!fakeTimersBefore && jest.isFakeTimers()) jest.useRealTimers();
  if (!fakeTimersBefore && !clockSetBefore && clockWasSet()) setSystemTime();
});
