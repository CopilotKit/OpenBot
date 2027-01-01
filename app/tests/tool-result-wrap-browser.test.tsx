import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { bundle } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { engines, shoot, style, THEMES } from "./press-at-once.harness";
import { test } from "./renderer-crash";

/**
 * A step's answer wraps inside its box at a phone's width, however long a word in it is.
 *
 * FOUND BY THE CONNECTOR PERMISSIONS JOURNEY (31 Dec 2026): a step refused because an admin made its
 * connector read-only opened to the server's reason, which names the action in full
 * ("composio-googlecalendar/GOOGLECALENDAR_SYNC_CALENDAR_STATE"). At 390px that one unbroken token
 * ran past the box's right edge and out of the column, in Chromium and WebKit.
 *
 * Here, in both places a step opens to its answer (a step in a folded group and a step on its own
 * line), at a phone's width: nothing in the answer stands past its box, and the page never scrolls
 * sideways.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/tool-result-wrap-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const ORIGIN = "http://openbot.test";
const PHONE = { width: 390, height: 844 };

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("tool-result-wrap.fixture.tsx");
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
  theme: (typeof THEMES)[number],
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: PHONE,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) =>
    new URL(route.request().url()).pathname === "/screens.js"
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
        }),
  );
  await page.goto(`${ORIGIN}/`);
  await page.getByRole("region", { name: "On its own line" }).waitFor();
  // The step on its own line opens to its answer.
  await page
    .getByRole("region", { name: "On its own line" })
    .locator("summary")
    .first()
    .click();
  await page
    .getByRole("region", { name: "On its own line" })
    .getByText(/GOOGLECALENDAR_SYNC_CALENDAR_STATE/)
    .waitFor();
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** Each place's words that stand past the place's own right edge, and whether the page scrolls sideways. */
async function spills(page: Page) {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const region of document.querySelectorAll("section[aria-label]")) {
      const box = region.getBoundingClientRect();
      const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects())
          if (rect.width > 0 && rect.right > box.right + 0.5)
            out.push(
              `${region.getAttribute("aria-label")}: ${node.textContent?.trim().slice(0, 40)}`,
            );
      }
    }
    return {
      sideways: document.documentElement.scrollWidth > innerWidth,
      spilling: [...new Set(out)],
    };
  });
}

describe.skipIf(!asked)("a step's answer at a phone's width", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      test(`a refusal naming an action in full wraps inside its box, in ${engine}, ${theme}`, async () => {
        const page = await open(engine, theme);
        try {
          await shoot(page, `tool-result-wrap-${engine}-${theme}-390`);
          expect(await spills(page)).toEqual({ sideways: false, spilling: [] });
        } finally {
          await page.close();
        }
      }, 60_000);
});
