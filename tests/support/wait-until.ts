// tests/support/wait-until.ts
/**
 * WAITS UNTIL SOMETHING HOLDS, WITH NO CLOCK OF ITS OWN. The one way a test in this repository waits
 * for a state it cannot await directly: a frame sent, a request seen, a line logged, a server
 * answering. Any package's tests import it from here (the web app, OpenBot Desktop, the management
 * agent, the root tests).
 *
 * WHY NO DEADLINE. On 11 Dec 2026 a test's wait gave up after 5 s of real time and threw, inside a
 * test whose own limit was also 5 s. The test timed out first; the wait's `throw` landed after the
 * test had ended, as "Unhandled error between tests", and failed a shard whose tests all passed. A
 * wait with a clock of its own races the test's limit: shorter, and a slow runner fails a test that
 * would have passed; the same or longer, and its failure lands after the test, on whatever runs
 * next. So the wait has no limit of its own. The test's own limit (bun's `timeout`,
 * `setDefaultTimeout`, `--timeout`) ends a wait that never succeeds, and says which test. That is
 * what Playwright's `expect(…).toPass()` does by default (timeout 0, read 11 Dec 2026,
 * https://playwright.dev/docs/test-assertions). Testing Library's `waitFor` and Vitest's
 * `vi.waitFor` keep a 1 s limit of their own (https://testing-library.com/docs/dom-testing-library/api-async/,
 * https://vitest.dev/api/vi.html), well under a test's 5 s: the coupling that broke here once the
 * two were set equal, and a real-clock bound a loaded runner breaks (scripts/real-clock-bounds.ts).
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
 *
 * scripts/real-clock-bounds.ts (DEADLINE) fails a test or helper that waits on a deadline of its own
 * again, and tests/wait-until.test.ts proves both halves on the real runner.
 */
import { afterAll, onTestFinished } from "bun:test";
import { AsyncResource } from "node:async_hooks";

export type WaitOptions = {
  /** How long to sleep between checks, in ms. Testing Library's and Vitest's default: 50. */
  every?: number;
};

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
  let over = false;
  try {
    atTestEnd(() => {
      over = true;
    });
  } catch (error) {
    if (error instanceof ConcurrentWithoutEnd) throw error;
    // Not inside a test or a hook (a module's top level): nothing ends this wait but its check.
  }
  for (;;) {
    if (over) return stopped(what);
    let value: T;
    try {
      value = await check();
    } catch (error) {
      if (over) return stopped(what, error);
      throw error;
    }
    if (over) return stopped(what);
    if (value) return value as Exclude<T, false | 0 | "" | null | undefined>;
    await Bun.sleep(every);
  }
}

/** The test is over: say what this wait never saw, and never settle. */
function stopped(
  what: string | (() => string),
  error?: unknown,
): Promise<never> {
  let said: string;
  try {
    said = typeof what === "function" ? what() : what;
  } catch (cause) {
    said = `(what it waited for could not be said: ${String(cause)})`;
  }
  const line = `waitUntil: the test ended while waiting for ${said}${error === undefined ? "" : ` (its last check threw: ${String(error)})`}`;
  process.stderr.write(`${line}\n`);
  return new Promise<never>(() => {});
}
