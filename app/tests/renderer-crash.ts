import type { Browser, BrowserContext, Page } from "playwright-core";
import {
  closeGo,
  currentGo,
  type Go,
  harnessTest,
  newGo,
  runGo,
} from "../../tests/support/browser-test";

export { setDefaultTimeout } from "../../tests/support/browser-test";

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
 *
 * A CRASH IS ALSO READ IN THE ERROR, because the crash event does not always come first. Playwright's
 * failure can say the page crashed before its event is counted; a test that was waiting on a page
 * that died failed for the browser's reason, and was called the test's because the count had not
 * moved yet. On CI that took the go the retry was meant to have.
 */

/** How many times a page's renderer has crashed in this process, as Playwright reported it. */
let renderersCrashed = 0;

/** Who is waiting for the next crash: each is told the moment Playwright reports one. */
const waitingForCrash = new Set<() => void>();

/*
 * WHAT ONE GO OF A TEST OPENED IS CLOSED WHEN THAT GO IS OVER, AND NOTHING IT LEFT RUNNING CAN FAIL
 * ANOTHER TEST. tests/support/browser-test.ts runs every test on its own clock and closes what a test
 * that ran out of time had open. A go this harness gives up on after a crash leaves the same behind:
 * its other pages, and whatever was still waiting on them. So every browser context opened in a go
 * is counted to it (`watchContext`), and when the go is run again after a crash those contexts are
 * closed first.
 */
export type { Go };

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
    const go = currentGo();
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
      const go = currentGo();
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
 * moment it comes. If the report still has not come after `CRASH_REPORT_MS`, the error may still
 * name a page crash (`PAGE_CRASHED`): those words are the browser's own verdict, so the test gets a
 * go. A target-gone error without those words—such as a page the test closed itself—is the test's.
 * Any other failure is the test's at once. This used to wait a fixed 100ms for every failure, which
 * a slow machine outran.
 */
const PAGE_GONE =
  /Target crashed|Page crashed|page crashed|Target page, context or browser has been closed|Target closed|browser has been closed/;

/** The words in a failure that say a page crashed, even when its crash event has not landed. */
const PAGE_CRASHED = /Page crashed|page crashed/;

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
      resolve(PAGE_CRASHED.test(String(error)));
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
    const go = newGo();
    started(go);
    try {
      await runGo(go, body);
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

/**
 * bun's `test`, where a test the browser's renderer crashed in runs again (`survivingRendererCrash`),
 * on the harness's own clock, so nothing a test left running outlives it
 * (tests/support/browser-test.ts): called directly, or through `test.skipIf`, `test.if`,
 * `test.each`, `test.serial` and `test.concurrent`. Everything else on it is bun's own.
 *
 * A long file whose tests each open their own page, context or server runs them side by side by
 * marking its groups `describe.concurrent` (bun's, as Vitest's `describe.concurrent` and
 * Playwright's `describe.configure({ mode: 'parallel' })`); CI caps them at four at a time
 * (`--max-concurrency`). A test in such a group that must run alone says so with `test.serial`.
 */
export const test = harnessTest(survivingRendererCrash);
