// extension/tests/support/until.ts
/**
 * THE ONE WAIT THE EXTENSION'S TESTS USE: until what the code does has happened, for as long as its
 * test runs, and not a moment after.
 *
 * Each test file once kept its own copy: poll the condition, and throw once `Date.now()` passed a
 * deadline of 3, 5 or 8 seconds. That deadline was a second limit on the real clock, beside the
 * test's own timeout (Bun's 5 s unless the file sets another), and it broke two ways when the suite
 * began running its files side by side (`bun test --parallel`):
 *
 *   - A loaded runner makes every wait longer, so a deadline that held on an idle machine runs out
 *     though nothing is wrong (scripts/real-clock-bounds.ts says why a real-clock upper bound fails
 *     under load).
 *   - The test's timeout fired first. Bun then fails the test and runs its afterEach, but cannot stop
 *     the test's body: its wait kept polling state the teardown had replaced, threw at its own
 *     deadline, and the run reported an "Unhandled error between tests" that belonged to no test
 *     (offscreen-index.test.ts on main, 11 Dec 2026), failing a shard whose tests all passed.
 *
 * So, as Playwright's auto-waiting, Vitest's `vi.waitFor` and Testing Library's `waitFor` do, a wait
 * here is re-checked when something happens and its only limit is the test's own timeout:
 *
 *   - It re-checks the condition at once whenever a harness calls `changed()` (the code under test
 *     posted a message that ends one of its steps), and otherwise every `every` ms, for state nothing
 *     announces. Call it where a step ends, not partway through one: a test woken mid-step goes on
 *     while the code is still working.
 *   - It has no deadline of its own. A wait that never holds meets the test's timeout, and fails that
 *     test, there.
 *   - It belongs to its test. The afterEach below ends every wait still running when the test ends,
 *     timed out or not, and names what it waited for, so the timeout says what never happened. An
 *     ended wait never settles, so the abandoned body goes no further, and an error its condition
 *     throws after the teardown is that teardown's, not a failure of the next test.
 *
 * extension/tests/until-owned.test.ts fails if a test here waits on a clock deadline of its own
 * again, and proves both halves on the real runner.
 */
import { afterEach } from "bun:test";

type Wait = { what: string; ended: boolean; wake: () => void };

const running = new Set<Wait>();

// Kept before any test can fake the timers: a wait runs on the real ones.
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

const forever = <T>() => new Promise<T>(() => undefined);

/** Re-checks every running wait now: a harness calls it when what its tests wait on may have changed. */
export function changed(): void {
  for (const wait of running) wait.wake();
}

/**
 * Resolves with the condition's value once it is truthy. No deadline: the test's own timeout is the
 * limit (see above).
 */
export async function until<T>(
  condition: () => T | Promise<T>,
  what: string,
  { every = 5 }: { every?: number } = {},
): Promise<NonNullable<T>> {
  const wait: Wait = { what, ended: false, wake: () => undefined };
  running.add(wait);
  try {
    for (;;) {
      let value: T;
      try {
        value = await condition();
      } catch (error) {
        if (wait.ended) return forever();
        throw error;
      }
      if (wait.ended) return forever();
      if (value) return value as NonNullable<T>;
      await new Promise<void>((resolve) => {
        const timer = realSetTimeout(resolve, every);
        wait.wake = () => {
          realClearTimeout(timer);
          resolve();
        };
      });
      if (wait.ended) return forever();
    }
  } finally {
    running.delete(wait);
  }
}

afterEach(() => {
  for (const wait of running) {
    wait.ended = true;
    console.error(`The test ended while it still waited for ${wait.what}.`);
    wait.wake();
  }
  running.clear();
});
