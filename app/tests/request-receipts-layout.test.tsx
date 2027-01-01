import { afterAll, beforeAll, describe } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import {
  bundle,
  ORIGIN,
  PHONE,
  packageDir,
  restyle,
  THEMES,
  type Theme,
  WIDE,
  type Window,
} from "./artifacts-screens.harness";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

/**
 * How a request closed, drawn in a real browser where it showed: the decision dock above the message
 * box, and Inbox, in light and dark, at a laptop's width and a phone's. Each receipt says who
 * answered, where, when and what came of it, and nothing scrolls sideways or is cut off.
 *
 * From the app's own components (request-receipts-layout.fixture.tsx), with the fixture's server
 * answering as the API does.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/request-receipts-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=webkit for WebKit. With OPENBOT_APP_SHOTS=<dir> each screen
 * is saved as receipts-<screen>-<engine>-<theme>-<width>.png.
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

/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("request-receipts-layout.fixture.tsx");
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      await playwright[engine].launch(
        engine === "chromium" ? { channel: "chromium" } : {},
      ),
    );
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(engine: string, theme: Theme, window: Window, at: string) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (browser-clock-pinned.test.ts says why).
  await page.clock.setFixedTime(DRAWN_AT);
  await page.goto(`${ORIGIN}${at}`);
  return page;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `receipts-${name}.png`) });
}

/** What a person would see wrong: sideways scroll, or a receipt's words cut off. */
function drawnWrong(page: Page) {
  return page.evaluate(() => {
    const wrong: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth)
      wrong.push("sideways");
    for (const receipt of document.querySelectorAll<HTMLElement>(
      "[data-slot='request-receipt']",
    )) {
      const box = receipt.getBoundingClientRect();
      if (box.right > innerWidth + 0.5 || box.left < -0.5)
        wrong.push(`off screen: ${receipt.dataset.requestId}`);
      if (receipt.scrollWidth > receipt.clientWidth + 1)
        wrong.push(`cut off: ${receipt.dataset.requestId}`);
    }
    return wrong;
  });
}

/** Each receipt drawn, by its request: how it closed, where and what came of it. */
function receipts(page: Page) {
  return page.$$eval("[data-slot='request-receipt']", (all) =>
    all.map((one) => {
      const receipt = one as HTMLElement;
      return [
        receipt.dataset.requestId,
        receipt.dataset.via,
        receipt.dataset.outcome,
        receipt.hasAttribute("data-corrected"),
      ].join(" ");
    }),
  );
}

describe.skipIf(!asked)("how a request closed, where it showed", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const size of [WIDE, PHONE]) {
        const name = `${engine}-${theme}-${size.width}`;

        test(`the dock keeps what closed elsewhere, in ${name}`, async () => {
          const page = await open(engine, theme, size, "/channel/conv-ledger");
          try {
            const dock = page.getByRole("region", { name: "Pending requests" });
            await dock
              .getByRole("heading", { name: "Send the March invoice to Acme" })
              .waitFor({ timeout: 15_000 });
            await restyle(page);
            await shoot(page, `dock-before-${name}`);

            await page.evaluate(() => window.closeElsewhere());
            await dock
              .locator("[data-slot='request-receipts']")
              .waitFor({ timeout: 15_000 });
            await restyle(page);
            await shoot(page, `dock-${name}`);
            await expectSettled(() => receipts(page)).toEqual([
              "q-drafts slack pending false",
              "a-send app done true",
            ]);
            await expectSettled(() => drawnWrong(page)).toEqual([]);

            // Put away, the dock is as it was for what still waits.
            await dock
              .getByRole("button", { name: "Dismiss receipts" })
              .click();
            await expectSettled(() => receipts(page)).toEqual([]);
            await restyle(page);
            await shoot(page, `dock-dismissed-${name}`);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`the dock with nothing left to answer, in ${name}`, async () => {
          const page = await open(engine, theme, size, "/channel/conv-ledger");
          try {
            const dock = page.getByRole("region", { name: "Pending requests" });
            await dock
              .getByRole("heading", { name: "Send the March invoice to Acme" })
              .waitFor({ timeout: 15_000 });
            await page.evaluate(() => window.closeElsewhere(true));
            await expectSettled(() => receipts(page)).toEqual([
              "q-quarter teams done false",
              "q-drafts slack pending false",
              "a-send app done true",
            ]);
            await restyle(page);
            await shoot(page, `dock-all-closed-${name}`);
            await expectSettled(() => drawnWrong(page)).toEqual([]);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`Inbox says how each row closed, in ${name}`, async () => {
          const page = await open(engine, theme, size, "/inbox?tab=done");
          try {
            await expectSettled(() => receipts(page)).toEqual([
              "r-teams teams not_done false",
              "r-rule rule done false",
            ]);
            await restyle(page);
            await shoot(page, `inbox-done-${name}`);
            await expectSettled(() => drawnWrong(page)).toEqual([]);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`Inbox's row whose request closed when its work stopped, opened, in ${name}`, async () => {
          const page = await open(engine, theme, size, "/inbox");
          try {
            const row = page.getByRole("article", {
              name: "Which customers should the renewal email go to?",
            });
            await expectSettled(() => receipts(page)).toEqual([
              "r-stopped none unknown false",
            ]);
            await restyle(page);
            await shoot(page, `inbox-review-${name}`);
            await row
              .getByRole("button", {
                name: "Answer · Which customers should the renewal email go to?",
              })
              .click();
            await row
              .locator(".inbox-answer [data-slot='request-receipt']")
              .waitFor({ timeout: 15_000 });
            await restyle(page);
            await shoot(page, `inbox-opened-${name}`);
            await expectSettled(() => drawnWrong(page)).toEqual([]);
          } finally {
            await page.close();
          }
        }, 90_000);
      }
});
