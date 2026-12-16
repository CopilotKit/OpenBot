import { test as bunTest } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { atTestEnd } from "../../tests/support/wait-until";

/*
 * A REAL-BROWSER TEST THAT THE BROWSER ITSELF CRASHED RUNS AGAIN, UP TO TWICE, AND SO DOES ONE WHERE
 * WEBKIT FAILED A NAVIGATION INSIDE ITSELF (`webKitFailedInside`, below). NOTHING ELSE DOES.
 *
 * Under CI's load (the WebKit job runs eight files at once, each with Chromium and WebKit), WebKit
 * on Linux kills its own web process now and then: a segmentation fault in its compositor thread
 * (`ThreadedCompositor`, inside `libWPEWebKit-2.0.so.1`), read from a core dump of it, with no error
 * in the page first. It came with the page's WebGL turned off and in a WebKit launched afresh, and
 * it hit whichever test had a page open: a home page, an organization that was out of reach. The
 * test then failed with "Target page, context or browser has been closed", for nothing it checks.
 *
 * So the real-browser test files take `test` from here instead of from bun:test, and every file
 * WebKit runs must (scripts/ci-changes.test.ts fails CI on one that doesn't). It is bun's own
 * `test`, with one difference: when a page's renderer crashed while the test ran, as Playwright
 * reports it (`page.on("crash")`), the test runs again, and the log says so, up to
 * `CRASH_RETRIES` times. A test that fails any other way fails on that go, as it always did.
 *
 * Two goes were not enough. On CI the same home test in WebKit crashed twice in a row, on main at
 * 52e5fc274 and on pull requests based on it, and failed the job for the crash alone: of 13 crashes
 * retried over main's last 14 runs, 11 were in first-message-thinking's home tests and 2 in
 * home-holds-still's.
 *
 * Every browser Playwright launches in the file's process is watched, however the file launches
 * it: the browser types are patched where Playwright keeps them, before any test runs.
 */

/** How many times a page's renderer has crashed in this process, as Playwright reported it. */
let renderersCrashed = 0;

/** Who is waiting for the next crash: each is told the moment Playwright reports one. */
const waitingForCrash = new Set<() => void>();

/*
 * WHAT ONE GO OF A TEST OPENED IS CLOSED WHEN THAT GO IS OVER, AND NOTHING IT LEFT RUNNING CAN FAIL
 * ANOTHER TEST.
 *
 * bun cannot stop a test's function once its limit is up: the function carries on after the test is
 * over (bun 1.4, tests/support/wait-until.ts says more). On CI (main run 49897857435, 16 Dec 2026)
 * new-version-banner.test.tsx's "a release finds a tab left in view" ran past its 30 s while a
 * `page.waitForFunction` of Playwright's own 30 s was still out. bun failed the test for its time and
 * ran it again (it passed), and a moment later the abandoned wait timed out: "Unhandled error between
 * tests", which failed the whole file for a test that had passed. A go this harness gave up on after
 * a crash leaves the same behind: its other pages, and whatever was still waiting on them.
 *
 * So each go runs in a scope of its own (`goOf`), every browser context opened in it is counted to
 * it, and when the go is over without having finished (its test's limit is up, or it is run again
 * after a crash) those contexts are closed, so every wait on their pages ends at once rather than
 * later, on another test's time. And once its test is over, a go's failure is only reported, never
 * thrown: nothing it says can be about that test any more. That is what Playwright's own runner does
 * when a test runs out of time: it tears down the test's pages and contexts, and what was still
 * waiting on them fails with the test, not after it (https://playwright.dev/docs/test-timeouts).
 */
export type Go = { contexts: Set<BrowserContext> };
const goOf = new AsyncLocalStorage<Go>();

/** Close every context `go` opened. A context already closed, or a browser gone, is no failure. */
async function closeGo(go: Go) {
  const contexts = [...go.contexts];
  go.contexts.clear();
  await Promise.all(contexts.map((context) => context.close().catch(() => {})));
}

/** Count every crash of a page made in `context`, and tell whoever is waiting for one. */
function watchContext(context: BrowserContext, go: Go | undefined) {
  go?.contexts.add(context);
  context.on("page", (page: Page) => {
    page.on("crash", () => {
      renderersCrashed += 1;
      for (const told of waitingForCrash) told();
    });
  });
  return context;
}

/**
 * What every context is given before a test can use it, whoever asked for it and however it got its
 * browser (launch, connect, connectOverCDP, launchPersistentContext): browser-bundle.ts's route for
 * split bundles' chunks. Here because this module already patches Playwright for every context
 * (`watchBrowser`); a second patch of the same methods would wrap this one's.
 */
const preparing = new Set<(context: BrowserContext) => Promise<unknown>>();

/** Give every browser context made from now on `prepare`, before the test gets it. */
export function onEveryContext(
  prepare: (context: BrowserContext) => Promise<unknown>,
) {
  preparing.add(prepare);
}

/** Watch every context `browser` makes, and so every page, `newPage`'s own included. */
function watchBrowser(browser: Browser) {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...args: Parameters<Browser["newContext"]>) => {
    const go = goOf.getStore();
    const context = await newContext(...args);
    for (const prepare of preparing) await prepare(context);
    return watchContext(context, go);
  };
  return browser;
}

/*
 * A BROWSER A TEST LEFT CLOSED IS LAUNCHED AGAIN FOR THE NEXT TEST, NOT HANDED ON CLOSED.
 *
 * A file launches its browser once and every test opens its pages in it. When one test's browser
 * went away (the browser process crashed, a test or its timeout closed it), every test after it in
 * the file failed with "Target page, context or browser has been closed", for nothing it checks:
 * on CI (12 Dec 2026) artifact-page-present-browser's "a deck that asks for full screen itself",
 * already set aside as flaky, took Chromium down, and "any other press leaves full screen alone",
 * set aside by no one, failed after it, twice running. Playwright's own runner does the same thing
 * a different way: after a failure it throws the worker away, browser and all, and starts a new one
 * for the next test (https://playwright.dev/docs/test-retries, "workers are always shutdown after
 * a test failure to guarantee pristine environment for following tests",
 * https://playwright.dev/docs/test-parallel).
 *
 * So a browser launched here is handed back as one that launches itself again, with the same
 * options, the next time a page or context is asked of it while it is closed. A test still fails
 * when its own browser goes away under it; only the tests after it get a browser that works.
 */
let browsersRelaunched = 0;

/** How many browsers a test had left closed were launched again: for this module's own test. */
export function relaunches(): number {
  return browsersRelaunched;
}

function relaunching(first: Browser, launch: () => Promise<Browser>): Browser {
  let current = first;
  let launching: Promise<Browser> | undefined;
  const live = async () => {
    if (current.isConnected()) return current;
    launching ??= launch().then((browser) => {
      current = browser;
      browsersRelaunched += 1;
      launching = undefined;
      console.warn(
        "The browser was closed by an earlier test, so it was launched again for this one.",
      );
      return browser;
    });
    return launching;
  };
  return new Proxy(first, {
    get(_target, key) {
      if (key === "newPage" || key === "newContext")
        return async (...args: unknown[]) => {
          const browser = await live();
          return (browser[key] as (...a: unknown[]) => unknown)(...args);
        };
      const value: unknown = Reflect.get(current, key, current);
      return typeof value === "function" ? value.bind(current) : value;
    },
  });
}

/** Patch Playwright's browser types once per process, when a test file asks for a real browser. */
if (process.env.OPENBOT_APP_BROWSER === "1") {
  const playwright = await import("playwright-core");
  for (const type of [playwright.chromium, playwright.webkit]) {
    const marked = type as typeof type & { rendererCrashWatched?: true };
    if (marked.rendererCrashWatched) continue;
    marked.rendererCrashWatched = true;
    const launch = type.launch.bind(type);
    type.launch = async (...args: Parameters<typeof type.launch>) => {
      const again = async () => watchBrowser(await launch(...args));
      return relaunching(await again(), again);
    };
    // Every other way a test gets a browser or a context gets the same: a browser reached through
    // launchServer and connect (live-turn-memory, long-turn-reopen, renderer-memory) is not one
    // `launch` made. Not relaunched: the server it was connected to is the test's own.
    // Both are overloaded; the arguments pass through untouched, whichever overload they are.
    type Connecting = (...args: unknown[]) => Promise<Browser>;
    const connect = type.connect.bind(type) as Connecting;
    type.connect = (async (...args: unknown[]) =>
      watchBrowser(await connect(...args))) as typeof type.connect;
    const connectOverCDP = type.connectOverCDP.bind(type) as Connecting;
    type.connectOverCDP = (async (...args: unknown[]) =>
      watchBrowser(
        await connectOverCDP(...args),
      )) as typeof type.connectOverCDP;
    const persistent = type.launchPersistentContext.bind(type);
    type.launchPersistentContext = async (
      ...args: Parameters<typeof type.launchPersistentContext>
    ) => {
      const go = goOf.getStore();
      const context = await persistent(...args);
      for (const prepare of preparing) await prepare(context);
      return watchContext(context, go);
    };
  }
}

/** How many renderer crashes Playwright has reported in this process: for this module's own test. */
export function rendererCrashes(): number {
  return renderersCrashed;
}

/** How many more goes a test gets when the browser's renderer crashed in it: three goes in all. */
export const CRASH_RETRIES = 2;

/*
 * WEBKIT FAILING A NAVIGATION INSIDE ITSELF IS THE SAME KIND OF FAULT, AND GETS THE SAME GOES.
 *
 * Under the same load, WebKit on Linux now and then fails a reload or a page load with its own
 * "WebKit encountered an internal error": its network loader's, raised before the page has loaded,
 * with nothing the page did in it. It hit conversation-switch.test.tsx's reload on CI (#2584, and on
 * #2669), and did not come back in 192 WebKit reloads of that test under CI's load. It is matched on
 * WebKit's own words, so any other failure of a navigation (a refused address, a page that never
 * loads, a timeout) is still the test's.
 */
const WEBKIT_INTERNAL_ERROR = "WebKit encountered an internal error";

/** Whether a test failed because WebKit failed a navigation inside itself. */
export function webKitFailedInside(error: unknown): boolean {
  return String(error).includes(WEBKIT_INTERNAL_ERROR);
}

/*
 * WHETHER A FAILURE WAS A CRASH IS READ FROM PLAYWRIGHT'S OWN CRASH EVENT, NOT FROM A CLOCK.
 *
 * Playwright reports a crash (`page.on("crash")`) before it fails the calls the crash broke, so a
 * failure the crash caused nearly always finds it counted already. A failure that says its page went
 * away (Playwright's words in `PAGE_GONE`) and finds no crash counted waits for one, and stops the
 * moment it comes, or after `CRASH_REPORT_MS` with none: then it is the test's. Any other failure is
 * the test's at once. It used to wait a fixed 100ms for every failure, which a slow machine outran.
 */
const PAGE_GONE =
  /Target crashed|Page crashed|page crashed|Target page, context or browser has been closed/;

/** The longest a failure that says its page went away waits for Playwright to report the crash. */
const CRASH_REPORT_MS = 3_000;

/** Whether a page's renderer crashed since the count stood at `before`, as `error` failed. */
async function crashedSince(before: number, error: unknown): Promise<boolean> {
  if (renderersCrashed !== before) return true;
  if (!PAGE_GONE.test(String(error))) return false;
  return new Promise((resolve) => {
    const told = () => {
      clearTimeout(none);
      waitingForCrash.delete(told);
      resolve(true);
    };
    const none = setTimeout(() => {
      waitingForCrash.delete(told);
      resolve(renderersCrashed !== before);
    }, CRASH_REPORT_MS);
    waitingForCrash.add(told);
  });
}

/**
 * Run `body`, and run it again if a page's renderer crashed while it ran, up to `CRASH_RETRIES`
 * times. Any other failure, and a crash on the last go, is the test's. A go given up on has the
 * contexts it opened closed before the next go starts. `started` is told of each go, so whoever ends
 * the test early can close what the go opened; `over` says the test has ended, and then no go starts.
 */
export async function survivingRendererCrash(
  body: () => unknown | Promise<unknown>,
  started: (go: Go) => void = () => {},
  over: () => boolean = () => false,
): Promise<void> {
  for (let tries = 0; ; tries += 1) {
    const before = renderersCrashed;
    const go: Go = { contexts: new Set() };
    started(go);
    try {
      await goOf.run(go, body);
      return;
    } catch (error) {
      const crashed = await crashedSince(before, error);
      const failedInside = !crashed && webKitFailedInside(error);
      if ((!crashed && !failedInside) || tries === CRASH_RETRIES || over())
        throw error;
      console.warn(
        crashed
          ? `The browser's renderer crashed during this test, so it runs again (${tries + 1} of ${CRASH_RETRIES}). The failure it caused: ${error}`
          : `WebKit failed a navigation inside itself during this test, so it runs again (${tries + 1} of ${CRASH_RETRIES}). The failure it caused: ${error}`,
      );
      // What the go given up on opened is closed first, so nothing it left waiting fails later.
      await closeGo(go);
    }
  }
}

/** Kept before any test can fake the timers: a test's limit is on the real ones. */
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

/**
 * How much longer bun is given than the test's own limit, which this harness keeps itself (below):
 * so bun's clock never ends a test first, while its go is still out.
 */
const BUN_GRACE_MS = 5_000;

/**
 * The test's own limit, the one it was given. A test given none has bun's (`--timeout`, or the
 * file's `setDefaultTimeout`), which a test file cannot read: then bun's clock ends the test, and
 * `atTestEnd` tells the harness so.
 */
function limitOf(options: Options): number | undefined {
  return typeof options === "number" ? options : options?.timeout;
}

/** The options bun is given: the test's own, with bun's limit `BUN_GRACE_MS` past the harness's. */
function bunsOptions(options: Options): Options {
  const limit = limitOf(options);
  if (limit === undefined) return options;
  return typeof options === "object" && options !== null
    ? { ...options, timeout: limit + BUN_GRACE_MS }
    : limit + BUN_GRACE_MS;
}

/** The test failed for its time, as bun says it, with what the harness did about it. */
class RanOutOfTime extends Error {
  override name = "RanOutOfTime";
}

/**
 * Run a test's goes (`survivingRendererCrash`) so that none of it outlives the test. When the test's
 * limit is up while a go is still out, the test fails for its time, the go's contexts are closed, and
 * whatever the go does after that is reported on stderr, never thrown. The limit is the harness's own
 * where it is known (`limitOf`); where it is not, bun's, which `atTestEnd` reports (a serial test's at
 * once; a concurrent test's when its block is over, if the block calls `endWaitsAfterAll`).
 */
function endingWithTest(body: () => unknown, options: Options): Promise<void> {
  const limit = limitOf(options);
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
    if (limit !== undefined)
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
    survivingRendererCrash(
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

type Body = Parameters<typeof bunTest>[1];
type Options = Parameters<typeof bunTest>[2];

/**
 * A test body that survives a renderer crash and ends with its test, and the options bun is given for
 * it. One that takes bun's `done` is left as it is, with its own options.
 */
function surviving(body: Body, options: Options): [Body, Options] {
  if (typeof body !== "function" || body.length > 0) return [body, options];
  return [
    () => endingWithTest(body as () => unknown, options),
    bunsOptions(options),
  ];
}

/**
 * A `test.each` body that survives a renderer crash and ends with its test. It is handed each row's
 * values, so it keeps the body's own `length`, which is what bun reads to tell whether it takes
 * `done`.
 */
function survivingEach(
  body: (...row: unknown[]) => unknown,
  options: Options,
): [Body, Options] {
  if (typeof body !== "function") return [body as Body, options];
  const wrapped = (...row: unknown[]) =>
    endingWithTest(() => body(...row), options);
  Object.defineProperty(wrapped, "length", { value: body.length });
  return [wrapped as Body, bunsOptions(options)];
}

/**
 * bun's `test`, where a test the browser's renderer crashed in runs again, and where nothing a test
 * left running outlives it (`endingWithTest`): called directly, or through `test.skipIf`, `test.if`,
 * `test.each`, `test.serial` and `test.concurrent`. Everything else on it is bun's own.
 *
 * A long file whose tests each open their own page, context or server runs them side by side by
 * marking its groups `describe.concurrent` (bun's, as Vitest's `describe.concurrent` and
 * Playwright's `describe.configure({ mode: 'parallel' })`); CI caps them at four at a time
 * (`--max-concurrency`). A test in such a group that must run alone says so with `test.serial`.
 */
export const test: typeof bunTest = new Proxy(bunTest, {
  apply: (target, _this, [name, body, options]: [string, Body, Options]) =>
    target(name, ...surviving(body, options)),
  get: (target, key) =>
    key === "serial" || key === "concurrent"
      ? (name: string, body: Body, options?: Options) =>
          target[key](name, ...surviving(body, options))
      : key === "skipIf" || key === "if"
        ? (condition: boolean) =>
            (name: string, body: Body, options?: Options) =>
              target[key](condition)(name, ...surviving(body, options))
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

/*
 * The rest of bun's `test` (`test.skip`, `test.todo`, `test.only`) called on bun's own `test`:
 * called on this Proxy instead, bun refuses it ("Expected this to be instanceof ScopeFunctions"),
 * and the whole file fails to load.
 */
function bunsOwn(target: typeof bunTest, key: string | symbol): unknown {
  const value: unknown = Reflect.get(target, key, target);
  return typeof value === "function" ? value.bind(target) : value;
}
