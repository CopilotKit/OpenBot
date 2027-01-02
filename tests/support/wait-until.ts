// tests/support/wait-until.ts
/**
 * WAITS UNTIL SOMETHING HOLDS, AND NO LONGER THAN {@link WAIT_WITHIN_MS}. The one way a test in this
 * repository waits for a state it cannot await directly: a frame sent, a request seen, a line logged,
 * a server answering. Any package's tests import it from here (the web app, OpenBot Desktop, the
 * management agent, the root tests).
 *
 * A DEADLINE OF ITS OWN, WELL UNDER THE TEST'S. On 14 Dec 2026 a browser test's wait for a replay to
 * end never held (main run 49401299049, app/tests/long-turn-reopen.test.tsx). With no deadline of its
 * own it waited out the test's whole 300 s limit, then the retry waited out 300 s more, and all the
 * run said was that the test had ended while waiting. So a wait gives up on its own, inside its test,
 * and says what it never saw: the test fails in a minute rather than ten, its retry starts while
 * there is time for one, and the failure names the wait. That is what the leaders' waits do, read 14
 * Dec 2026: Playwright's `expect.poll` and web-first assertions give up after 5 s inside a test's
 * 30 s (https://playwright.dev/docs/test-timeouts); Cypress's retried queries after 4 s
 * (https://docs.cypress.io/app/core-concepts/retry-ability); Testing Library's `waitFor` and
 * Vitest's `vi.waitFor` after 1 s (https://testing-library.com/docs/dom-testing-library/api-async/,
 * https://vitest.dev/guide/recipes/wait-for). Playwright's `toPass()` alone waits on the test's
 * limit by default. A wait that needs longer says so: `{ within: 120_000 }`.
 *
 * WHY IT IS GENEROUS, AND WHY IT CANNOT LAND AFTER ITS TEST. On 11 Dec 2026 a wait with a deadline of
 * 5 s, inside a test whose limit was also 5 s, threw after the test had timed out, as "Unhandled error
 * between tests". Two things keep that from coming back. The deadline is long (a minute: twice
 * Playwright's own default for a wait, and four times the CI limit of most browser tests, which end
 * such a wait first, as before), so a loaded runner that is slow, not stuck, still passes. And a wait
 * whose test has ended never throws (below), whichever clock came first.
 *
 * WHAT HAPPENS WHEN THE TEST ENDS FIRST. bun cannot stop a test's function once its limit is up: the
 * function carries on after the test is over (bun 1.4). So the wait asks bun to tell it when its
 * test is over (`onTestFinished`, https://bun.com/docs/test/lifecycle, which bun runs after a
 * timed-out test too). From then on it never settles and never throws: it writes what it was
 * waiting for to stderr, beside the test's timeout, and the rest of that test's function never
 * runs. An error the check throws while the test is running fails the test, as it should; one
 * thrown after the test is over is only reported, as nothing it says can be about the test any more.
 * Called from a hook (`beforeAll`, `afterEach`), the hook is what ends it, the same way.
 *
 * SO CLEANUP GOES IN A HOOK, NOT A `finally`. A wait that never ends never reaches the `finally`
 * around it. What must be undone when the test fails (a server, a page, a global the test changed)
 * is undone in `afterEach` or `atTestEnd(…)` below.
 *
 * Resolves with the first truthy value `check` returns, so a wait can hand back what it found:
 *
 *   const row = await waitUntil(() => rows.find((r) => r.id === id), "the row");
 *   await waitUntil(() => frames.length > 0, "a frame", { every: 10 });
 *   await waitUntil(() => replay.over, () => `the replay over (${replay.sent} sent)`, { within: 120_000 });
 *
 * `what` names what never happened; as a function it is read when the wait gives up, so it can say
 * where things stood. scripts/real-clock-bounds.ts (DEADLINE) fails a test or helper that keeps a
 * deadline loop of its own rather than this one, and tests/wait-until.test.ts proves each half on
 * the real runner.
 */
import { afterAll, onTestFinished } from "bun:test";
import { AsyncResource } from "node:async_hooks";

/**
 * How long a wait waits before it fails its test, saying what it never saw: a minute. Long enough
 * that a loaded runner that is only slow passes; short enough that a stuck wait in a test of several
 * minutes fails in one, with time left for its retry.
 */
export const WAIT_WITHIN_MS = 60_000;

/**
 * HOW LONG A TESTING LIBRARY WAIT WAITS: a `findBy…`, `waitFor` or `waitForElementToBeRemoved` in a
 * test of the web app that gives no limit of its own. Four seconds, where Testing Library's own
 * default is one (https://testing-library.com/docs/dom-testing-library/api-configuration,
 * `asyncUtilTimeout`). A screen's first drawing took 1.0 to 1.6 s on a busy machine, and tests that
 * passed alone failed on the one second; tests had taken to writing 2 or 3 s into each wait they saw
 * fail, one at a time. Four is Cypress's default for a retried query
 * (https://docs.cypress.io/app/core-concepts/retry-ability), and it stays under bun's five seconds a
 * test (https://bun.com/docs/test), so a wait for something that never comes fails inside its test
 * and says what it never found. app/tests/preload.ts sets it before every test;
 * app/tests/find-limit.test.tsx fails a wait that writes a shorter limit as a bare number. A wait that
 * is a claim about speed ("at once", "before the next read") keeps its shorter limit under a name
 * that says so.
 */
export const FIND_WITHIN_MS = 4_000;

export type WaitOptions = {
  /** How long to sleep between checks, in ms. Testing Library's and Vitest's default: 50. */
  every?: number;
  /** How long to wait before failing, in ms: {@link WAIT_WITHIN_MS} unless the wait says. */
  within?: number;
};

/** A wait that gave up, inside its test: what it never saw, and for how long it looked. */
export class WaitGaveUp extends Error {
  override name = "WaitGaveUp";
}

/** Kept before any test can fake the timers: a wait's deadline is on the real ones. */
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const realNow = Date.now.bind(Date);

/**
 * CONCURRENT TESTS. bun runs no hook of a concurrent test's own: `onTestFinished`, `afterEach` and
 * `afterAll` all throw when called inside one ("It cannot be called inside a concurrent test", bun
 * 1.4, https://bun.com/docs/test/lifecycle). So nothing can tell a wait in a concurrent test that its
 * test is over. The block those tests run in can: `endWaitsAfterAll()`, called first in the
 * `describe.concurrent(…)` block (or at the top of a file of `test.concurrent(…)`), ends every wait
 * still running and runs every `atTestEnd` cleanup left by its tests once they are all done, before
 * the block's own `afterAll` closes what they read. A wait or a cleanup in a concurrent test of a
 * block that does not call it fails at once, saying so, rather than leave a wait that can throw after
 * its test.
 */
const leftByConcurrentTests: (() => unknown)[] = [];
let blocksEndingWaits = 0;

export function endWaitsAfterAll(): void {
  blocksEndingWaits += 1;
  afterAll(async () => {
    blocksEndingWaits -= 1;
    for (const cleanup of leftByConcurrentTests.splice(0)) {
      try {
        await cleanup();
      } catch (error) {
        // Every test of the block is over: nothing it says can fail one of them any more.
        process.stderr.write(
          `atTestEnd: a cleanup left by a concurrent test threw: ${String(error)}\n`,
        );
      }
    }
  });
}

/** A wait or a cleanup in a concurrent test whose block does not call `endWaitsAfterAll()`. */
class ConcurrentWithoutEnd extends Error {}

/**
 * Runs `cleanup` once the current test (or hook) has ended, however it ended, timed out included,
 * in the async context it was registered from. In a concurrent test: once every test of its block
 * has ended (`endWaitsAfterAll`, above).
 *
 * Use it, not `onTestFinished` itself. Inside an AsyncLocalStorage scope bun 1.4 takes any function
 * handed to `onTestFinished` for one that takes a `done` callback: one that does not call `done`
 * holds the hook until it times out, unless it settles within the same microtask turn. This hands
 * bun a function that does take `done`, and calls it once `cleanup` has settled, so it holds in a
 * scope and out of one.
 */
export function atTestEnd(cleanup: () => unknown): void {
  const run = AsyncResource.bind(cleanup);
  try {
    onTestFinished((done: (error?: unknown) => void) => {
      Promise.resolve()
        .then(run)
        .then(
          () => done(),
          (error) => done(error),
        );
    });
  } catch (error) {
    if (!/concurrent test/.test(String(error))) throw error;
    if (blocksEndingWaits === 0)
      throw new ConcurrentWithoutEnd(
        "A wait or a cleanup in a concurrent test needs endWaitsAfterAll() called first in its describe.concurrent block (tests/support/wait-until.ts): bun runs no hook of a concurrent test's own.",
      );
    leftByConcurrentTests.push(run);
  }
}

export async function waitUntil<T>(
  check: () => T | Promise<T>,
  what: string | (() => string),
  options: WaitOptions = {},
): Promise<Exclude<T, false | 0 | "" | null | undefined>> {
  const every = options.every ?? 50;
  const within = options.within ?? WAIT_WITHIN_MS;
  let over = false;
  try {
    atTestEnd(() => {
      over = true;
    });
  } catch (error) {
    if (error instanceof ConcurrentWithoutEnd) throw error;
    // Not inside a test or a hook (a module's top level): nothing ends this wait but its check.
  }
  const began = realNow();
  /*
   * Clock-bound on purpose: the wait's own deadline, well under its test's limit (see the top of
   * this file). A check that never returns (a read of a page that stopped answering) is bounded too:
   * it is raced against what is left of the deadline, so the wait still gives up on time.
   */
  let gaveUp: ReturnType<typeof realSetTimeout> | undefined;
  const deadline = new Promise<typeof GAVE_UP>((resolve) => {
    // A timer past 2^31 - 1 ms (or Infinity) fires at once: no deadline is no timer.
    if (within <= MOST_TIMER_MS)
      gaveUp = realSetTimeout(() => resolve(GAVE_UP), within);
  });
  try {
    for (;;) {
      if (over) return stopped(what);
      let value: T | typeof GAVE_UP;
      try {
        value = await Promise.race([check(), deadline]);
      } catch (error) {
        if (over) return stopped(what, error);
        throw error;
      }
      if (over) return stopped(what);
      if (value === GAVE_UP)
        throw new WaitGaveUp(giveUp(what, realNow() - began));
      if (value) return value as Exclude<T, false | 0 | "" | null | undefined>;
      const pause = await Promise.race([Bun.sleep(every), deadline]);
      if (over) return stopped(what);
      if (pause === GAVE_UP)
        throw new WaitGaveUp(giveUp(what, realNow() - began));
    }
  } finally {
    realClearTimeout(gaveUp);
  }
}

const GAVE_UP: unique symbol = Symbol("gave up");
const MOST_TIMER_MS = 2 ** 31 - 1;

/** What a wait that gave up says: what it never saw, and how long it looked. */
function giveUp(what: string | (() => string), ms: number): string {
  return `waitUntil: never saw ${said(what)} within ${Math.round(ms / 1000)} s`;
}

function said(what: string | (() => string)): string {
  try {
    return typeof what === "function" ? what() : what;
  } catch (cause) {
    return `(what it waited for could not be said: ${String(cause)})`;
  }
}

/** The test is over: say what this wait never saw, and never settle. */
function stopped(
  what: string | (() => string),
  error?: unknown,
): Promise<never> {
  const line = `waitUntil: the test ended while waiting for ${said(what)}${error === undefined ? "" : ` (its last check threw: ${String(error)})`}`;
  process.stderr.write(`${line}\n`);
  return new Promise<never>(() => {});
}
