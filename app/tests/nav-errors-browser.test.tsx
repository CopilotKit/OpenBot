import { afterAll, beforeAll, describe, expect } from "bun:test";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { PLAN_ID } from "./artifacts-api";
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

/**
 * What the stand-in server refused of what it serves, and any join token the app asked for. Asking
 * for a join token to learn whether a run is going is what drew the 409 on staging: a fresh
 * conversation has none to join. Whether a run is going is a read (getConversationRunStatus).
 */
function refused(page: Page) {
  return page.evaluate(() => {
    const seen = window as unknown as {
      refused: string[];
      unanswered: string[];
      writes: string[];
    };
    return {
      refused: seen.refused,
      joinTokens: seen.unanswered.filter((asked) =>
        asked.includes("/join-tokens"),
      ),
      /*
       * A write sent again under its own Idempotency-Key while the first is on its way: the server
       * refuses the second with 409 IDEMPOTENCY_IN_PROGRESS, as staging refused the app's opening
       * report. A write is sent once; asking again is a new write with a new key.
       */
      twice: seen.writes.filter(
        (write, at) =>
          !write.endsWith("(no key)") && seen.writes.indexOf(write) !== at,
      ),
    };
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
  // The new design opens Bots as Explore Bots, in the side panel.
  { to: "/bots", ready: "text=Included with OpenBot" },
  { to: "/skills", ready: "[data-slot=page-title]" },
  { to: "/routines", ready: ".shell-main h1" },
  { to: "/settings", ready: "[data-slot=page-title]" },
  { to: "/", ready: ".shell-main [data-slot=composer], .shell-main h1" },
];

/** Settings pages left mid-load on staging, where WebKit raised a cancelled read as an error. */
const LEFT_LOADING = [{ to: "/settings/teams" }, { to: "/settings" }];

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
          await page
            .locator(one.ready)
            .first()
            .waitFor({ timeout: 30_000 })
            .catch(async (error: unknown) => {
              // Which page never drew, and what it showed instead, for whoever reads the failure.
              const shown = await page.locator("body").innerText();
              throw new Error(`${one.to} never drew: ${shown.slice(0, 600)}`, {
                cause: error,
              });
            });
        }
        // at once: every page has drawn; what the app raised and asked is the whole record.
        expect(await refused(page)).toEqual({
          refused: [],
          joinTokens: [],
          twice: [],
        });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 180_000);

    test(`leaving every page while it loads raises no error, in ${engine}`, async () => {
      const { page, errors } = await open(engine, `/?slow=${SLOW_MS}`);
      try {
        await page
          .locator(".shell-main [data-slot=composer], .shell-main h1")
          .first()
          .waitFor({ timeout: 30_000 });
        // Each page left as soon as it is opened, its reads still on their way (each answer comes
        // SLOW_MS late), as a person clicking through does: what it asked is given up, never an error.
        for (const one of [...LEFT_LOADING, ...PAGES]) await go(page, one.to);
        const last = PAGES[PAGES.length - 1];
        await page.locator(last.ready).first().waitFor({ timeout: 30_000 });
        // Every read asked, the given-up ones included, has been answered or dropped.
        await expectSettled(() =>
          page.evaluate(
            () => (window as unknown as { inFlight: number }).inFlight,
          ),
        ).toBe(0);
        // at once: everything the pages asked has settled; what they raised is the whole record.
        expect(await refused(page)).toEqual({
          refused: [],
          joinTokens: [],
          twice: [],
        });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 180_000);

    /*
     * FOUND BY THE END-TO-END RUN ON BUILD 269, in WebKit: "useSidePanel is used inside the new
     * design's frame only." on the way from a Bot's chat to its artifact. A part drawn in both designs
     * asked for the frame's side panel where the page was drawn without the frame. The frame's
     * handles (`useSidePanel`, `useShell`) now answer outside it, opening nothing.
     */
    for (const design of ["new", "old"] as const) {
      test(`Artifacts and an artifact open with no error in the ${design} design, in ${engine}`, async () => {
        const { page, errors } = await open(
          engine,
          `/channel/main-ledger?slow=${SLOW_MS}&design=${design}`,
        );
        try {
          await page
            .locator("[data-slot=composer]")
            .first()
            .waitFor({ timeout: 30_000 });
          await go(page, "/artifacts");
          await page
            .locator("[data-artifact-id]")
            .first()
            .waitFor({ timeout: 30_000 });
          await go(page, "/artifacts", { artifact: PLAN_ID });
          await page
            .locator(
              "[data-slot=artifact-full-page] h1, [data-slot=artifact-full-page] h2",
            )
            .first()
            .waitFor({ timeout: 30_000 });
          // at once: both pages have drawn; what they raised and asked is the whole record.
          expect(await refused(page)).toEqual({
            refused: [],
            joinTokens: [],
            twice: [],
          });
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }, 180_000);
    }
  }
});
