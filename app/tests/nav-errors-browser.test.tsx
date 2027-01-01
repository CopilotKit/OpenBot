import { afterAll, beforeAll, describe, expect } from "bun:test";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
// A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts).
import { test } from "./renderer-crash";

/**
 * Going about the new design on a slow server raises no error: no uncaught error or rejection in the
 * page, nothing logged as an error, and no request the server refuses.
 *
 * FOUND BY THE END-TO-END RUN ON STAGING, 1 JAN 2027, in ordinary use of the new design:
 * - "Transition was aborted because of timeout in DOM update", thrown into the page as a new Bot
 *   opened. Its view transition's update waited for the Bot's first view with animation frames,
 *   which don't run while the update does, so the browser timed the transition out, and nothing
 *   handled its rejected `ready`. Every transition now starts through `changeView`
 *   (lib/view-transition.ts; view-transition-guard.test.ts holds every file to it).
 * - "Failed to load resource: 409" at a new chat's first message: whether a Bot was working was asked
 *   by making a join token, which a conversation nobody had run in yet refused. It is asked with a
 *   read now, which answers that as no run (getConversationRunStatus).
 *
 * The stand-in server (nav-errors.fixture.tsx) answers everything late, as a loaded server does,
 * so each page's data arrives after its transition has begun.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/nav-errors-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit.
 */
const asked = ownBrowsersAsked();
const ORIGIN = "http://openbot.test";
/** Later than a view transition's update may wait for its new view, as a loaded server is. */
const SLOW_MS = 700;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "nav-errors.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

let script: string;
const browsers: Browser[] = [];
const launched = new Map<string, Promise<Browser>>();

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

type Engine = "chromium" | "webkit";

/** The page, and every error it raised or logged since it opened. */
async function open(
  engine: Engine,
  path: string,
): Promise<{ page: Page; errors: string[] }> {
  const playwright = await import("playwright-core");
  let browser = launched.get(engine);
  if (!browser) {
    browser = (
      engine === "chromium"
        ? playwright.chromium.launch({ channel: "chromium" })
        : playwright.webkit.launch()
    ).then((one) => {
      browsers.push(one);
      return one;
    });
    launched.set(engine, browser);
  }
  // Motion on, as most people have it: a transition only runs when it may move.
  const page = await (await browser).newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "no-preference",
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`page error: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error")
      errors.push(`console error: ${message.text()}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 400)
      errors.push(`${response.status()} ${response.url()}`);
  });
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 204, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  return { page, errors };
}

/** What the stand-in server refused, and what it was asked and didn't know. */
function refused(page: Page) {
  return page.evaluate(() => {
    const seen = window as unknown as { refused: string[]; unanswered: string[] };
    return { refused: seen.refused, unanswered: seen.unanswered };
  });
}

/** Go to a page as a link does, through the app's router. */
function go(page: Page, to: string, search: Record<string, unknown> = {}) {
  return page.evaluate(
    ([path, query]) =>
      (
        window as unknown as {
          router: { navigate: (to: object) => Promise<void> };
        }
      ).router.navigate({ to: path, search: query }),
    [to, search] as const,
  );
}

/** The new design's main pages, and what each shows once its data has come. */
const PAGES = [
  { to: "/inbox", ready: ".shell-main h1, .shell-main h2" },
  { to: "/channel/main-ledger", ready: "[data-slot=main-chat-heading]" },
  { to: "/channel/sub-ledger", ready: "[data-slot=subthread-heading]" },
  { to: "/bots", ready: "[data-slot=page-title]" },
  { to: "/skills", ready: "[data-slot=page-title]" },
  { to: "/routines", ready: ".shell-main h1" },
  { to: "/settings", ready: "[data-slot=page-title]" },
  { to: "/", ready: ".shell-main [data-slot=composer], .shell-main h1" },
];

describe.skipIf(!asked)("the new design on a slow server", () => {
  for (const engine of selectedEngines(process.env.OPENBOT_APP_ENGINES)) {
    test(`every main page opens with no error and nothing refused, in ${engine}`, async () => {
      const { page, errors } = await open(engine, `/?slow=${SLOW_MS}`);
      try {
        await page
          .locator(".shell-main [data-slot=composer], .shell-main h1")
          .first()
          .waitFor({ timeout: 30_000 });
        for (const one of PAGES) {
          await go(page, one.to);
          await page.locator(one.ready).first().waitFor({ timeout: 30_000 });
        }
        // at once: every page has drawn; what the app raised and asked is the whole record.
        expect(await refused(page)).toEqual({ refused: [], unanswered: [] });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 180_000);

    test(`making a Bot carries it to its first view with no error, however slow, in ${engine}`, async () => {
      const { page, errors } = await open(engine, `/bots?slow=${SLOW_MS}`);
      try {
        await page.locator("[data-slot=page-title]").first().waitFor({
          timeout: 30_000,
        });
        await go(page, "/bots", { new: true });
        await page.getByLabel("Name").fill("Tally");
        await page.getByRole("button", { name: /^Create( Bot)?$/ }).click();
        // The new Bot's first view, reached after the slow server has answered.
        await page.locator(".first-greeting").waitFor({ timeout: 30_000 });
        await expectSettled(() => page.url()).toMatch(/\/channel\/main-bot-/);
        // The birth is over, transition and all: a timed-out one rejected only after the browser's wait.
        await expectSettled(() =>
          page.evaluate(() => "birth" in document.documentElement.dataset),
        ).toBe(false);
        // at once: everything the page did is over; what it raised and asked is the whole record.
        expect(await refused(page)).toEqual({ refused: [], unanswered: [] });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 180_000);
  }
});
