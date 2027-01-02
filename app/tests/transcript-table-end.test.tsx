import { afterAll, beforeAll, describe, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { stylesheet as appStylesheet } from "./page-style";
import { test } from "./renderer-crash";

/**
 * A CONVERSATION ENDS AT ITS NEWEST TURN, HOWEVER LONG THE TABLES ABOVE IT.
 *
 * Seen in OpenBot 1.2.8 on OpenBot Desktop (Atai's daily briefing, a routine): under the newest
 * firing and its folded work, the conversation scrolled on through screens of empty space, every
 * time it was opened. An earlier answer was a table of meetings, each row linking its Slides deck and
 * its Docs notes. A long table scrolls inside a box of its own, cut to 300px, and a document link
 * carries its type for a screen reader in a `sr-only` span, which is positioned absolutely. That box
 * was not positioned, so the spans in the rows it cut off belonged to the message's bubble instead,
 * outside the box and outside the bubble's `overflow-hidden`: a pixel each, nothing to see, but the
 * conversation scrolled to reach the last of them, the table's whole height below its end.
 *
 * In a real browser, because only layout says how far a conversation scrolls. The transcript is the
 * real component, bundled from the fixture beside this file, with the app's own stylesheet, opened
 * as a conversation is opened again: at its end.
 *
 * - The conversation scrolls no further than its newest row and the column's padding under it.
 * - The newest turn is in view at the end.
 * - The table still scrolls inside its own box, and every link in it still says its type to a
 *   screen reader.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/transcript-table-end.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, the engine OpenBot Desktop
 * draws with on a Mac, as CI runs it. With OPENBOT_APP_SHOTS=<dir> each case is saved as
 * transcript-table-end-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];
const ORIGIN = "http://openbot.test";
/** The transcript column's padding under its last row (`py-6`). */
const COLUMN_END = 24;
/** The fixture's table rows, each with a Slides link and a Docs link. */
const MEETINGS = 40;
const SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "transcript-table-end.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

const browsers = new Map<string, Browser>();
let script: string;
/** The app's whole stylesheet, built once and served in the page so it lays out styled. */
let css = "";

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      engine === "webkit"
        ? await playwright.webkit.launch()
        : // The CI job installs full Chromium without the headless shell.
          await playwright.chromium.launch({ channel: "chromium" }),
    );
  css = await appStylesheet();
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** The conversation opened again, at its end, styled from the first frame. */
async function open(
  browser: Browser,
  theme: "light" | "dark",
  size: { width: number; height: number },
): Promise<Page> {
  const page = await browser.newPage({ viewport: size });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
      });
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({ status: 404, body: "{}" });
  });
  await page.goto(`${ORIGIN}/?theme=${theme}`);
  await page.locator('[data-streamdown="table"]').first().waitFor();
  await still(page);
  return page;
}

/** How far the conversation scrolls past its last row, and where its newest turn is at the end. */
function theEnd(page: Page) {
  return page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>(
      '[data-slot="message-scroller-viewport"]',
    );
    const content = document.querySelector<HTMLElement>(
      '[data-slot="message-scroller-content"]',
    );
    if (!viewport || !content) throw new Error("no conversation drawn");
    viewport.scrollTop = viewport.scrollHeight;
    const top = content.getBoundingClientRect().top;
    let rows = 0;
    for (const row of content.querySelectorAll("[data-message-id]"))
      rows = Math.max(rows, row.getBoundingClientRect().bottom - top);
    const newest = document
      .querySelector('[data-message-id="firing-newest"]')
      ?.getBoundingClientRect();
    const view = viewport.getBoundingClientRect();
    return {
      // Only meaningful for a conversation longer than the view, which the fixture's is.
      longerThanTheView: rows > viewport.clientHeight,
      pastTheEnd: Math.round(viewport.scrollHeight - rows),
      newestInView:
        newest !== undefined &&
        newest.bottom > view.top &&
        newest.top < view.bottom,
    };
  });
}

describe.skipIf(!asked)("a conversation's end, under a long table", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const size of SIZES)
        test(`${engine}, ${theme}, ${size.width}px: the conversation ends at its newest turn`, async () => {
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await open(browser, theme, size);
          try {
            const end = await theEnd(page);
            // Saved before anything is checked, so a failing case shows what it saw.
            if (shots) {
              await still(page);
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `transcript-table-end-${engine}-${theme}-${size.width}.png`,
                ),
              });
            }
            expect(end.longerThanTheView).toBe(true);
            // Nothing past the newest row but the column's own padding (it was the table's height).
            expect(end.pastTheEnd).toBeLessThanOrEqual(COLUMN_END + 1);
            expect(end.newestInView).toBe(true);

            // The table still scrolls in its own box, and every link still says what it is.
            const table = page.locator('[data-streamdown="table"]').first();
            const box = await table.evaluate((element) => {
              const scroller = element.parentElement as HTMLElement;
              return {
                scrolls: scroller.scrollHeight > scroller.clientHeight + 1,
                height: scroller.clientHeight,
              };
            });
            expect(box.scrolls).toBe(true);
            expect(box.height).toBeLessThanOrEqual(301);
            await expectSettled(() =>
              table.getByRole("link", { name: /, Slides$/ }).count(),
            ).toBe(MEETINGS);
            await expectSettled(() =>
              table.getByRole("link", { name: /, Doc$/ }).count(),
            ).toBe(MEETINGS);
          } finally {
            await page.close();
          }
        }, 60_000);
});
