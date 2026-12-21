import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { bundle } from "./artifacts-screens.harness";
import { BUNDLE_ORIGIN } from "./browser-bundle";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { engines } from "./press-at-once.harness";
import { test } from "./renderer-crash";

/**
 * A Bot's SVG keeps its own `<style>`, and those rules style the diagram and nothing else.
 *
 * The diagram is drawn in the app's own page, so a rule in it that names the page around it (a
 * heading, an approval's choices) would restyle the app. Here, in a real browser, a diagram whose
 * stylesheet reaches for the page draws with its own rules, the page around it is untouched, and
 * nothing in it is asked for from another host (diagram-styles-browser.fixture.tsx).
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/diagram-styles-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const ORIGIN = "http://openbot.test";

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("diagram-styles-browser.fixture.tsx");
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
): Promise<{ page: Page; outside: string[]; errors: string[] }> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({ reducedMotion: "reduce" });
  const outside: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("request", (request) => {
    const url = request.url();
    if (
      !url.startsWith(`${ORIGIN}/`) &&
      !url.startsWith(`${BUNDLE_ORIGIN}/`) &&
      !/^(data|blob|about):/.test(url)
    )
      outside.push(url);
  });
  await page.route(
    (url) =>
      !url.href.startsWith(ORIGIN) && !url.href.startsWith(BUNDLE_ORIGIN),
    (route) => route.fulfill({ status: 204, body: "" }),
  );
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
      });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(`${ORIGIN}/`);
  await page.getByRole("heading", { name: "Diagram styles" }).waitFor();
  await page.waitForFunction(
    () => document.querySelector('section[aria-label] [role="img"] svg rect'),
    undefined,
    { timeout: 20_000 },
  );
  await still(page);
  return { page, outside, errors };
}

describe.skipIf(!asked)("a Bot's SVG styles only itself", () => {
  for (const engine of engines)
    test(`the page around a diagram keeps its own look, in ${engine}`, async () => {
      const { page, outside, errors } = await open(engine);
      try {
        const seen = await page.evaluate(() => {
          const heading = document.querySelector("h1") as HTMLElement;
          const allow = document.querySelector(
            '[data-choice="allow"]',
          ) as HTMLElement;
          const deny = document.querySelector('[data-choice="deny"]');
          const rect = document.querySelector(
            "section[aria-label] svg rect.inside",
          ) as SVGRectElement;
          const named = document.querySelector(
            "section[aria-label] svg rect.named",
          ) as SVGRectElement;
          return {
            headingColor: getComputedStyle(heading).color,
            headingBackground: getComputedStyle(heading).backgroundColor,
            allowShown: getComputedStyle(allow).visibility,
            denyAfter: deny ? getComputedStyle(deny, "::after").content : "",
            insideFill: getComputedStyle(rect).fill,
            namedFill: getComputedStyle(named).fill,
          };
        });
        // The diagram's own rules still draw it, including one that names the <svg> itself, as
        // Mermaid's do.
        expect(seen.insideFill).toBe("rgb(0, 128, 0)");
        expect(seen.namedFill).toBe("rgb(0, 0, 255)");
        // Nothing in its stylesheet was asked for from another host.
        await still(page);
        expect(outside).toEqual([]);
        // Nothing outside the diagram took its rules.
        expect(seen.headingColor).not.toBe("rgb(255, 0, 0)");
        expect(seen.headingBackground).not.toBe("rgb(255, 0, 0)");
        expect(seen.allowShown).toBe("visible");
        expect(seen.denyAfter).not.toContain("Allow once");
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
});
