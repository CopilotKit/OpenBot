import { test as bunTest } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright-core";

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
 * So the real-browser test files take `test` from here instead of from bun:test. It is bun's own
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

/** Count every crash of a page made in `context`. */
function watchContext(context: BrowserContext) {
  context.on("page", (page: Page) => {
    page.on("crash", () => {
      renderersCrashed += 1;
    });
  });
  return context;
}

/** Watch every context `browser` makes, and so every page, `newPage`'s own included. */
function watchBrowser(browser: Browser) {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...args: Parameters<Browser["newContext"]>) =>
    watchContext(await newContext(...args));
  return browser;
}

/** Patch Playwright's browser types once per process, when a test file asks for a real browser. */
if (process.env.OPENBOT_APP_BROWSER === "1") {
  const playwright = await import("playwright-core");
  for (const type of [playwright.chromium, playwright.webkit]) {
    const marked = type as typeof type & { rendererCrashWatched?: true };
    if (marked.rendererCrashWatched) continue;
    marked.rendererCrashWatched = true;
    const launch = type.launch.bind(type);
    type.launch = async (...args: Parameters<typeof type.launch>) =>
      watchBrowser(await launch(...args));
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

/**
 * Run `body`, and run it again if a page's renderer crashed while it ran, up to `CRASH_RETRIES`
 * times. Any other failure, and a crash on the last go, is the test's.
 */
export async function survivingRendererCrash(
  body: () => unknown | Promise<unknown>,
): Promise<void> {
  for (let go = 0; ; go += 1) {
    const before = renderersCrashed;
    try {
      await body();
      return;
    } catch (error) {
      // Playwright says the renderer crashed as the calls waiting on its page fail: let it say so.
      await new Promise((done) => setTimeout(done, 100));
      const crashed = renderersCrashed !== before;
      const failedInside = !crashed && webKitFailedInside(error);
      if ((!crashed && !failedInside) || go === CRASH_RETRIES) throw error;
      console.warn(
        crashed
          ? `The browser's renderer crashed during this test, so it runs again (${go + 1} of ${CRASH_RETRIES}). The failure it caused: ${error}`
          : `WebKit failed a navigation inside itself during this test, so it runs again (${go + 1} of ${CRASH_RETRIES}). The failure it caused: ${error}`,
      );
    }
  }
}

type Body = Parameters<typeof bunTest>[1];

/** A test body that survives one renderer crash. One that takes bun's `done` is left as it is. */
function surviving(body: Body): Body {
  if (typeof body !== "function" || body.length > 0) return body;
  return () => survivingRendererCrash(body as () => unknown);
}

type Options = Parameters<typeof bunTest>[2];

/**
 * bun's `test`, where a test the browser's renderer crashed in runs again: called directly, or
 * through `test.skipIf` and `test.if`. Everything else on it is bun's own.
 */
export const test: typeof bunTest = new Proxy(bunTest, {
  apply: (target, _this, [name, body, options]: [string, Body, Options]) =>
    target(name, surviving(body), options),
  get: (target, key, receiver) =>
    key === "skipIf" || key === "if"
      ? (condition: boolean) => (name: string, body: Body, options?: Options) =>
          target[key](condition)(name, surviving(body), options)
      : Reflect.get(target, key, receiver),
});
