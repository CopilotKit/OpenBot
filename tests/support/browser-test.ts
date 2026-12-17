import {
  setDefaultTimeout as bunsSetDefaultTimeout,
  test as bunTest,
} from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { BROWSER_TEST_TIMEOUT_MS } from "../../scripts/browser-test-timeout";
import { atTestEnd } from "./wait-until";

/*
 * EVERY REAL-BROWSER TEST RUNS ON ITS OWN CLOCK, KEPT HERE, AND NOTHING IT LEFT RUNNING OUTLIVES IT.
 *
 * bun cannot stop a test's function once its limit is up: the function carries on after the test is
 * over (bun 1.4, wait-until.ts says more). On CI (main run 49897857435, 16 Dec 2026)
 * new-version-banner.test.tsx's "a release finds a tab left in view" ran past its 30 s while a
 * `page.waitForFunction` of Playwright's own 30 s was still out. bun failed the test for its time and
 * ran it again (it passed), and a moment later the abandoned wait timed out: "Unhandled error between
 * tests", which failed the whole file for a test that had passed.
 *
 * So the real-browser test files take `test` and `setDefaultTimeout` from here (or from
 * app/tests/renderer-crash.ts, which builds its `test` on this one), never from bun:test, and
 * scripts/browser-files.test.ts fails CI on one that doesn't. Every test gets a limit the harness
 * keeps itself: its own (`test(name, fn, ms)`), else its file's `setDefaultTimeout`, else the run's
 * (`runsDefault`). bun is given that limit and `BUN_GRACE_MS` more, so bun's clock never ends a test
 * first, side by side (`describe.concurrent`, where bun tells no one a test is over) or not. When the limit is up the test
 * fails for its time, every browser context it opened is closed, so whatever was still waiting on
 * their pages ends at once, and what the test does after that is reported on stderr, never thrown.
 * That is what Playwright's own runner does when a test runs out of time: it tears down the test's
 * pages and contexts, and what was still waiting on them fails with the test, not after it
 * (https://playwright.dev/docs/test-timeouts). Vitest's `testTimeout` is the runner's too: one
 * default for every test, 15 s in its browser mode (https://vitest.dev/config/testtimeout).
 */

/** Anything a test opens that closing ends: a browser context, and its pages with it. */
export type Closable = { close(): Promise<unknown> };

/** One go of a test: what it opened. */
export type Go = { contexts: Set<Closable> };
const goOf = new AsyncLocalStorage<Go>();

/** The go this code runs in, if a test's. */
export function currentGo(): Go | undefined {
  return goOf.getStore();
}

/** A new go, with nothing opened yet. */
export function newGo(): Go {
  return { contexts: new Set() };
}

/** Run `body` as `go`: every context opened in it is counted to `go`. */
export async function runGo(go: Go, body: () => unknown): Promise<void> {
  await goOf.run(go, body);
}

/** Close every context `go` opened. A context already closed, or a browser gone, is no failure. */
export async function closeGo(go: Go): Promise<void> {
  const contexts = [...go.contexts];
  go.contexts.clear();
  await Promise.all(contexts.map((context) => context.close().catch(() => {})));
}

const counted = new WeakSet<object>();

/**
 * `browser`, with every context it makes from now on, `newPage`'s own included, counted to the go
 * that made it, so the harness closes it when its test runs out of time. For a browser Playwright
 * was not patched for (app/tests/renderer-crash.ts patches every browser in an app test's process).
 * Once per browser: a shared one (shared-browser.ts) is handed to many files.
 */
export function closedWithItsTest<B extends object>(browser: B): B {
  const makes = browser as {
    newContext?: (...args: unknown[]) => Promise<Closable>;
  };
  if (counted.has(browser) || typeof makes.newContext !== "function")
    return browser;
  counted.add(browser);
  const newContext = makes.newContext.bind(browser);
  makes.newContext = async (...args: unknown[]) => {
    const go = goOf.getStore();
    const context = await newContext(...args);
    go?.contexts.add(context);
    return context;
  };
  return browser;
}

/** Kept before any test can fake the timers: a test's limit is on the real ones. */
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

/**
 * How much longer bun is given than the test's own limit, which this harness keeps itself: so bun's
 * clock never ends a test first, while its go is still out.
 */
const BUN_GRACE_MS = 5_000;

/**
 * A browser test's limit when neither it nor its file gives one: TEST_TIMEOUT_MS, which CI's jobs
 * set beside the `--timeout` they give bun, else the browser tests' own default
 * (scripts/browser-test-timeout.ts), which is what every one of those jobs gives. bun's `--timeout`
 * itself reaches no test (it is not in `process.argv`), so to give a run longer locally, set
 * TEST_TIMEOUT_MS.
 */
const runsDefault = (() => {
  const ms = Number(process.env.TEST_TIMEOUT_MS);
  return Number.isFinite(ms) && ms > 0 ? ms : BROWSER_TEST_TIMEOUT_MS;
})();

/** Each file's own default (`setDefaultTimeout`), by the file: one process runs many files. */
const fileDefaults = new Map<string, number>();

/**
 * bun's `setDefaultTimeout`, which this harness also keeps as the limit of every test in the file
 * that calls it and gives none of its own. Call it at the file's top level, before its tests.
 */
export function setDefaultTimeout(milliseconds: number): void {
  fileDefaults.set(Bun.main, milliseconds);
  bunsSetDefaultTimeout(milliseconds);
}

type Options = Parameters<typeof bunTest>[2];
type Body = Parameters<typeof bunTest>[1];

/** A test's limit: its own, else its file's default, else the run's. Read as it is declared. */
function limitOf(options: Options): number {
  const own = typeof options === "number" ? options : options?.timeout;
  return own ?? fileDefaults.get(Bun.main) ?? runsDefault;
}

/** The options bun is given: the test's own, with bun's limit `BUN_GRACE_MS` past the harness's. */
function bunsOptions(options: Options, limit: number): Options {
  return typeof options === "object" && options !== null
    ? { ...options, timeout: limit + BUN_GRACE_MS }
    : limit + BUN_GRACE_MS;
}

/** The test failed for its time, as bun says it, with what the harness did about it. */
class RanOutOfTime extends Error {
  override name = "RanOutOfTime";
}

/**
 * How a test's body is run: in one go or more (renderer-crash.ts runs it again after a crash). It
 * tells `started` of each go, so the harness can close what the go opened, and starts none once
 * `over` says the test has ended.
 */
export type Runner = (
  body: () => unknown,
  started: (go: Go) => void,
  over: () => boolean,
) => Promise<void>;

/** One go, as a test with no retry runs. */
const oneGo: Runner = async (body, started) => {
  const go = newGo();
  started(go);
  await runGo(go, body);
};

/**
 * Run a test's goes so that none of it outlives the test. When the test's limit is up while a go is
 * still out, the test fails for its time, the go's contexts are closed, and whatever the go does
 * after that is reported on stderr, never thrown. Should bun end the test first all the same (a
 * hook that overran), `atTestEnd` tells the harness so.
 */
function endingWithTest(
  body: () => unknown,
  limit: number,
  run: Runner,
): Promise<void> {
  const goes: Go[] = [];
  let over = false;
  let timer: ReturnType<typeof realSetTimeout> | undefined;
  return new Promise<void>((resolve, reject) => {
    const end = () => {
      if (over) return;
      over = true;
      realClearTimeout(timer);
      for (const go of goes) void closeGo(go);
    };
    try {
      atTestEnd(end);
    } catch {
      // A concurrent test in a block without endWaitsAfterAll(): its limit below ends it.
    }
    // Clock-bound on purpose: the test's own limit, kept here so bun's never ends the test first.
    timer = realSetTimeout(() => {
      if (over) return;
      reject(
        new RanOutOfTime(
          `this test timed out after ${limit}ms, so the pages it had open were closed.`,
        ),
      );
      end();
    }, limit);
    run(
      body,
      (go) => goes.push(go),
      () => over,
    ).then(
      () => {
        if (over) return;
        over = true;
        realClearTimeout(timer);
        resolve();
      },
      (error) => {
        if (over) {
          process.stderr.write(
            `A test's go failed after its test was over, so it fails no test: ${String(error)}\n`,
          );
          return;
        }
        over = true;
        realClearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * bun's `test`, where each test runs through `run` on the harness's own clock (`endingWithTest`):
 * called directly, or through `test.skipIf`, `test.if`, `test.each`, `test.serial` and
 * `test.concurrent`. Everything else on it is bun's own. A body that takes bun's `done` is left as
 * it is, on bun's clock.
 */
export function harnessTest(run: Runner): typeof bunTest {
  const surviving = (body: Body, options: Options): [Body, Options] => {
    if (typeof body !== "function" || body.length > 0) return [body, options];
    const limit = limitOf(options);
    return [
      () => endingWithTest(body as () => unknown, limit, run),
      bunsOptions(options, limit),
    ];
  };
  // A `test.each` body is handed each row's values, so it keeps the body's own `length`, which is
  // what bun reads to tell whether it takes `done`.
  const survivingEach = (
    body: (...row: unknown[]) => unknown,
    options: Options,
  ): [Body, Options] => {
    if (typeof body !== "function") return [body as Body, options];
    const limit = limitOf(options);
    const wrapped = (...row: unknown[]) =>
      endingWithTest(() => body(...row), limit, run);
    Object.defineProperty(wrapped, "length", { value: body.length });
    return [wrapped as Body, bunsOptions(options, limit)];
  };
  // Each of `test`'s forms is wrapped the same way, however they chain: `test.skipIf(x).each(rows)`,
  // `test.concurrent.each(rows)`, `test.serial.if(x)`.
  const wrap = (form: typeof bunTest): typeof bunTest =>
    new Proxy(form, {
      apply: (target, _this, [name, body, options]: [string, Body, Options]) =>
        target(name, ...surviving(body, options)),
      get: (target, key) =>
        key === "serial" || key === "concurrent"
          ? wrap(target[key] as typeof bunTest)
          : key === "skipIf" || key === "if"
            ? (condition: boolean) =>
                wrap(target[key](condition) as typeof bunTest)
            : key === "each"
              ? (table: unknown[]) =>
                  (
                    name: string,
                    body: (...row: unknown[]) => unknown,
                    options?: Options,
                  ) =>
                    (target.each as (rows: unknown[]) => typeof target)(table)(
                      name,
                      ...survivingEach(body, options),
                    )
              : bunsOwn(target, key),
    });
  return wrap(bunTest);
}

/*
 * The rest of bun's `test` (`test.skip`, `test.todo`, `test.only`) called on bun's own `test`:
 * called on the Proxy instead, bun refuses it ("Expected this to be instanceof ScopeFunctions"),
 * and the whole file fails to load.
 */
function bunsOwn(target: typeof bunTest, key: string | symbol): unknown {
  const value: unknown = Reflect.get(target, key, target);
  return typeof value === "function" ? value.bind(target) : value;
}

/** bun's `test`, on the harness's own clock, one go each: for a browser test with no crash retry. */
export const test = harnessTest(oneGo);
