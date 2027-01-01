import { afterAll, beforeAll, describe, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { bundle, stylesheet } from "./artifacts-screens.harness";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
// A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts).
import { test } from "./renderer-crash";

/**
 * Artifacts in the new design's side panel, in a real Chromium and WebKit, light and dark, on a
 * computer's screen and a phone's: the list, an artifact with its bar, tabs and the rows under it,
 * its comments and its Share dialog, held to the design's measurements (geometry scenes artifacts,
 * artDetail, artComments and artShare), against the spec-checked artifacts server.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifacts-panel-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each screen.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;
const ORIGIN = "http://openbot.test";

let script: string;
const launched = new Map<string, Promise<Browser>>();

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("artifacts-panel.fixture.tsx");
}, 180_000);

afterAll(async () => {
  await Promise.all(
    [...launched.values()].map(async (browser) => (await browser).close()),
  );
}, BROWSER_TEARDOWN_MS);

/** Style the page for every class it has drawn so far. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

type Engine = "chromium" | "webkit";
type Theme = "light" | "dark";

async function open(
  engine: Engine,
  theme: Theme,
  viewport: { width: number; height: number },
): Promise<Page> {
  const playwright = await import("playwright-core");
  let browser = launched.get(engine);
  if (!browser) {
    browser =
      engine === "chromium"
        ? playwright.chromium.launch({ channel: "chromium" })
        : playwright.webkit.launch();
    launched.set(engine, browser);
  }
  const page = await (await browser).newPage({
    viewport,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  return page;
}

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

/** An element's box and the computed values the design measures; an empty box is never measured. */
async function measure(page: Page, selector: string) {
  const found = await page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const box = element.getBoundingClientRect();
      const css = getComputedStyle(element);
      return {
        x: box.x,
        y: box.y,
        w: box.width,
        h: box.height,
        size: Number.parseFloat(css.fontSize),
        weight: Number(css.fontWeight),
        padTop: Number.parseFloat(css.paddingTop),
        padLeft: Number.parseFloat(css.paddingLeft),
        gap: Number.parseFloat(css.columnGap),
        radius: Number.parseFloat(css.borderTopLeftRadius),
      };
    });
  if (found.w === 0 || found.h === 0)
    throw new Error(
      `${selector} is ${found.w}x${found.h}: measured before the page's classes were styled.`,
    );
  return found;
}

const near = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected)).toBeLessThan(1);

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

describe.skipIf(!asked)("Artifacts in the side panel", () => {
  for (const engine of ["chromium", "webkit"] as const)
    for (const theme of ["light", "dark"] as const)
      for (const [device, viewport] of [
        ["desktop", DESKTOP],
        ["phone", PHONE],
      ] as const) {
        test(`${device}: the list, an artifact, its comments and Share hold the design's values, in ${engine}, ${theme}`, async () => {
          const page = await open(engine, theme, viewport);
          const name = (screen: string) =>
            `${screen}-${device}-${theme}-${engine}`;
          try {
            await page.locator("#open-artifacts").waitFor();
            await style(page);

            // The list: Pinned first (the plan), then the rest, each a two-line entry.
            await page.locator("#open-artifacts").click();
            await page
              .locator(".artifact-entry")
              .getByText("Q3 launch plan")
              .waitFor();
            await style(page);
            await expectSettled(() =>
              page.getByRole("heading", { name: "Pinned" }).count(),
            ).toBe(1);
            const label = await measure(
              page,
              ".artifact-list .artifact-subhead",
            );
            near(label.size, 12);
            expect(label.weight).toBe(530);
            const entry = await measure(
              page,
              ".artifact-entry > .artifact-row",
            );
            // The artifacts scene's `.wRow`: 63 tall, 11/10 padded, a 12px gap, 3px round; the
            // phone's two lines 15px and 13px.
            near(entry.h, device === "desktop" ? 63 : 64.7);
            near(entry.padTop, 11);
            near(entry.padLeft, 10);
            near(entry.gap, 12);
            near(entry.radius, 3);
            const title = await measure(
              page,
              ".artifact-entry .artifact-row-text b",
            );
            near(title.size, device === "desktop" ? 14 : 15);
            expect(title.weight).toBe(550);
            if (device === "desktop") {
              const panel = await measure(page, "#side-panel");
              // 12px in from the panel's edge and its 1px rule, as the scene's row at x 1049.8.
              near(entry.x - panel.x, 13);
            }
            await save(page, name("artifacts"));

            // An artifact: the bar, the tabs, the preview, then Show in conversation and Download.
            await page
              .locator(".artifact-entry")
              .getByRole("button", { name: /^Q3 launch plan/ })
              .click();
            await page.locator(".artifact-bar").waitFor();
            await page
              .getByRole("link", { name: /^Show in conversation/ })
              .waitFor();
            await style(page);
            const body = await measure(page, "#side-panel-body");
            const bar = await measure(page, ".artifact-bar");
            // The design's bar: at the body's top, 34.46 tall; on a phone every control is 44.
            near(bar.y - body.y, 4);
            near(bar.h, device === "desktop" ? 34.46 : 44);
            const version = await measure(page, ".artifact-bar .artifact-act");
            near(version.size, 13);
            expect(version.weight).toBe(530);
            near(version.padTop, 8);
            const tabs = await measure(page, ".artifact-tabs");
            // 10px under the bar; 36px tall and its rule.
            near(tabs.y - (bar.y + bar.h), 10);
            near(tabs.h, 37);
            const shown = await measure(
              page,
              '.artifact-tabs [role="tab"][aria-selected="true"]',
            );
            near(shown.size, device === "desktop" ? 13 : 14);
            expect(shown.weight).toBe(610);
            const preview = await measure(page, ".artifact-preview");
            near(preview.y - (tabs.y + tabs.h), 17);
            const conversation = await measure(
              page,
              ".artifact-after > .artifact-row",
            );
            // The artDetail scene's row under the artifact: 62.3 tall (13.5px on 1.5, then 12px).
            if (device === "desktop") near(conversation.h, 62.3);
            await expectSettled(() =>
              page
                .getByRole("link", { name: /^Show in conversation/ })
                .getByText("Q3 launch plan")
                .count(),
            ).toBe(1);
            await save(page, name("artDetail"));

            // Its comments: Add a comment and Resolved on one line, then the empty line.
            await page.getByRole("tab", { name: /^Comments/ }).click();
            await page
              .getByText(
                "Add a comment here or select words in the preview to discuss them.",
              )
              .waitFor();
            await style(page);
            const controls = await measure(page, ".artifact-comment-controls");
            near(controls.y - (tabs.y + tabs.h), 10);
            await save(page, name("artComments"));

            // Share: the desk, 430 wide on a computer, its title 15px at 610.
            await page.getByRole("tab", { name: "Preview" }).click();
            await page.getByRole("button", { name: "Share" }).click();
            await page
              .getByRole("dialog", { name: "Share artifact" })
              .waitFor();
            await style(page);
            const desk = await measure(page, ".artifact-desk");
            if (device === "desktop") near(desk.w, 430);
            near(desk.padLeft, 21);
            near(desk.radius, 3);
            const deskTitle = await measure(
              page,
              '.artifact-desk [data-slot="dialog-title"]',
            );
            near(deskTitle.size, 15);
            expect(deskTitle.weight).toBe(610);
            await save(page, name("artShare"));
          } finally {
            await page.close();
          }
        }, 120_000);
      }
});
