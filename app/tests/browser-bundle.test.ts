import { afterAll, beforeAll, describe, expect } from "bun:test";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import type { Browser, BrowserContext, Page, Route } from "playwright-core";
import { waitUntil } from "../../tests/support/wait-until";
import { BUNDLE_ORIGIN, browserBuild } from "./browser-bundle";
import { LAZY_WORDS } from "./browser-bundle-lazy";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.

/**
 * A real-browser test's page loads what the app's build would load at once, and the rest only when
 * the page asks for it (app/tests/browser-bundle.ts).
 *
 * FOUND IN CI (15 December 2026): `Bun.build` wrote every module a fixture could ever reach into the
 * one file each page loads, the app's lazily loaded Mermaid, PDF.js and Shiki grammars included,
 * a median of 31.5 MB a page carried through Playwright's `route.fulfill`, and main's real-browser
 * shards ran 6 to 8 runner minutes longer once one more card reached the artifact viewer.
 *
 * In Chromium and WebKit, from browser-bundle.fixture.ts built by `browserBuild` as every browser
 * test builds: the entry point the test serves holds nothing of the module the page imports only
 * on a press, and the page never asks for it before the press. Pressed, it is fetched from
 * `BUNDLE_ORIGIN` and drawn, and the module both share is the one the press counted on.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/browser-bundle.test.ts
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const ORIGIN = "http://openbot.test";
const FIXTURE = join(import.meta.dir, "browser-bundle.fixture.ts");
const WORKER_WORDS = "The worker beside the chunk's code answered, from";

let script: string;
const engines: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  const built = await browserBuild({
    entrypoints: [FIXTURE],
    target: "browser",
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  script = await entry.text();
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    engines,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of engines) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** The fixture's page, and every address it has asked the bundle's origin for. */
async function open(
  browser: Browser | BrowserContext,
  stubElsewhere = false,
): Promise<{ page: Page; asked: string[] }> {
  const page = await browser.newPage();
  if (stubElsewhere) {
    // Every other site stubbed, as import-screens-browser and staging-icon-browser stub them: on the
    // context by a function of the URL, on the page by `**/*`, each registered after the bundle's.
    await page.context().route(
      (url) => url.origin !== ORIGIN,
      (route) => route.fulfill({ contentType: "text/html", body: "" }),
    );
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === ORIGIN
        ? route.fallback()
        : route.fulfill({ status: 404, body: "" }),
    );
    // A route taken away by the handler it was given is gone, whatever it was wrapped in.
    const broken = (route: Route) =>
      route.fulfill({ status: 500, body: "this route was taken away" });
    await page.route("**/*", broken);
    await page.unroute("**/*", broken);
  }
  const fetched: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith(BUNDLE_ORIGIN)) fetched.push(request.url());
  });
  page.on("pageerror", (error) => console.error(error));
  // On the context, as file-viewer-browser answers PDF.js's worker: a worker's own request is the
  // context's, not the page's.
  await page.context().route(`${ORIGIN}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/page.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (pathname === "/browser-bundle-worker.js")
      return route.fulfill({
        contentType: "text/javascript",
        body: `postMessage(${JSON.stringify(WORKER_WORDS)} + " " + self.location.origin);`,
      });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><script type="module" src="/page.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  return { page, asked: fetched };
}

describe.skipIf(!asked)("a browser test's bundle", () => {
  test("holds what loads at once, and leaves what loads on a press to its own chunk", async () => {
    // Bundled whole, as before, the entry point held them (red before browserBuild split it).
    expect(script).not.toContain(LAZY_WORDS);
    for (const [, browser] of engines) await pressAndDraw(browser);
  }, 60_000);

  // FOUND IN CI (16 December 2026): import-screens-browser stubs every other site, and its route,
  // registered after the bundle's, answered the page's chunks with an empty page.
  test("loads its chunks under a test's own routes for every other site, on the page and its context", async () => {
    for (const [, browser] of engines) await pressAndDraw(browser, true);
  }, 60_000);

  // FOUND IN CI (15 December 2026): live-turn-memory's browser comes from launchServer and connect,
  // not launch, so its pages were never given the bundle's origin and the page drew nothing.
  test("loads its chunks in a browser reached any way a test reaches one: connected, or a persistent context", async () => {
    const playwright = await import("playwright-core");
    const server = await playwright.chromium.launchServer({
      host: "127.0.0.1",
      // CI installs full Chromium without the headless shell.
      channel: "chromium",
    });
    const profile = mkdtempSync(join(tmpdir(), "browser-bundle-"));
    try {
      const connected = await playwright.chromium.connect(server.wsEndpoint());
      try {
        await pressAndDraw(connected);
      } finally {
        await connected.close();
      }
      const persistent = await playwright.chromium.launchPersistentContext(
        profile,
        { channel: "chromium" },
      );
      try {
        await pressAndDraw(persistent);
      } finally {
        await persistent.close();
      }
    } finally {
      await server.close();
      rmSync(profile, { recursive: true, force: true });
    }
  }, 60_000);
});

/** Press the fixture's button and see the lazily loaded chunk draw, fetched on the press. */
async function pressAndDraw(
  browser: Browser | BrowserContext,
  stubElsewhere = false,
) {
  const { page, asked: fetched } = await open(browser, stubElsewhere);
  try {
    const press = page.getByRole("button", { name: "Load the rest" });
    await press.waitFor();
    const before = fetched.length;
    await press.click();
    const status = page.getByRole("status");
    // One press, counted on the module the entry and the chunk share: one copy of it, not two
    // (a second copy would read 0, as two Reacts would break every hook).
    await waitUntil(
      async () => (await status.textContent()) === `${LAZY_WORDS} (presses: 1)`,
      "the lazy chunk's words, with the one press the entry counted",
      { within: 10_000 },
    );
    // The press fetched what the page had not loaded before it.
    expect(fetched.length).toBeGreaterThan(before);
    // The chunk's worker, found from its script's address, started on the page's own origin, as
    // PDF.js's worker must (FOUND IN CI, 15 December 2026: from a chunk's own origin it never did).
    const log = page.getByRole("log");
    await waitUntil(
      async () => (await log.textContent()) === `${WORKER_WORDS} ${ORIGIN}`,
      "the worker's answer, from the page's origin",
      { within: 10_000 },
    );
  } finally {
    await page.close();
  }
}

test("a page that would load more than the ceiling with its entry point fails its build, naming what", async () => {
  const failed = await browserBuild(
    { entrypoints: [FIXTURE], target: "browser" },
    1,
  ).then(
    () => undefined,
    (error: unknown) => String(error),
  );
  expect(failed).toMatch(
    /browser-bundle\.fixture\.ts loads .* MB with its entry point/,
  );
}, 30_000);
