/**
 * A browser test's assertion on the page, read again until it holds: Playwright's web-first
 * assertion, for tests that drive playwright-core under bun:test.
 *
 *   await expectSettled(() => page.getByRole("dialog").count()).toBe(0);
 *   await expectSettled(async () => (await box.innerText()).trim()).toBe("Hi");
 *   await expectSettled(() => button.isDisabled()).not.toBe(true);
 *
 * `expect(await page.getByRole("dialog").count()).toBe(0)` reads the page once. Right after a
 * press, a dialog closing or a stylesheet landing the page is still on its way (a closing dialog
 * stays in the page through its exit; a passage is measured and cut a frame after its styles land),
 * and under a full CI run the read sometimes comes first: the test fails on a screen about to be
 * right. Playwright's `await expect(locator).toHaveCount(0)` reads again until the matcher holds
 * (https://playwright.dev/docs/test-assertions, "Auto-retrying assertions"), and so does this, with
 * the matchers of bun's own `expect`, so a test asserts exactly what it asserted before.
 *
 * A read that never holds gives up after the shared wait's deadline (`WAIT_WITHIN_MS`, a minute, in
 * tests/support/wait-until.ts, which says why), well inside a long test's limit, and fails with the
 * matcher's own failure, the last it met: as Playwright's web-first assertions give up after their
 * own 5 s inside a test's 30 s (https://playwright.dev/docs/test-timeouts). A test of a shorter limit
 * still meets that first, as before. It reads at once, then again after 20, 50 and every 100 ms, as
 * Playwright's own pollers step up.
 *
 * scripts/browser-settle.test.ts fails on a read taken once in a browser test, unless an
 * `// at once:` comment above it says one moment is the point.
 */
import { expect, type Matchers } from "bun:test";
import { WAIT_WITHIN_MS } from "./wait-until";

// Kept before any test can fake the timers: a read waits on the real ones.
const realSetTimeout = globalThis.setTimeout;
const realNow = Date.now.bind(Date);

/** How long to wait before each next read, as Playwright's pollers step up; the last repeats. */
const PAUSES_MS = [0, 20, 50, 100];

type Retried<M> = {
  [K in keyof M]: M[K] extends (...args: infer A) => unknown
    ? (...args: A) => Promise<void>
    : never;
};

type Plain<T> = Omit<Matchers<T>, "not" | "resolves" | "rejects">;

export type Settled<T> = Retried<Plain<T>> & { not: Retried<Plain<T>> };

function matchers<T>(read: () => T | Promise<T>, negated: boolean): Settled<T> {
  return new Proxy({} as Settled<T>, {
    get(_, name) {
      if (name === "not") return matchers(read, !negated);
      // Not a promise itself: `await expectSettled(read)` without a matcher is a mistake.
      if (typeof name !== "string" || name === "then") return undefined;
      return async (...args: unknown[]) => {
        let missed: unknown;
        const began = realNow();
        for (let attempt = 0; ; attempt++) {
          // Clock-bound on purpose: the read's own deadline, well inside a long test's limit, so a
          // read that never holds fails with what it last read rather than the test's timeout.
          if (attempt > 0 && realNow() - began >= WAIT_WITHIN_MS) {
            if (missed instanceof Error)
              missed.message = `never held within ${Math.round((realNow() - began) / 1000)} s: ${missed.message}`;
            throw missed;
          }
          let value: T;
          try {
            value = await read();
          } catch (error) {
            // The page closed under a read that never held (the test ran out of time, and its
            // browser closed): say what never held.
            if (missed instanceof Error) {
              missed.cause = error;
              throw missed;
            }
            throw error;
          }
          const match = (negated
            ? expect(value).not
            : expect(value)) as unknown as Record<string, unknown>;
          const matcher = match[name];
          if (typeof matcher !== "function")
            throw new TypeError(`expect has no matcher ${name}`);
          try {
            matcher.apply(match, args);
            return;
          } catch (error) {
            missed = error;
          }
          const pause =
            PAUSES_MS[Math.min(attempt, PAUSES_MS.length - 1)] ?? 100;
          await new Promise((resolve) => realSetTimeout(resolve, pause));
        }
      };
    },
  });
}

/** Reads `read` again until the matcher holds. Await the matcher. */
export function expectSettled<T>(read: () => T | Promise<T>): Settled<T> {
  return matchers(read, false);
}
