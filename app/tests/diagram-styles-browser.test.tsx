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
let reachScript: string;
let picturesScript: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("diagram-styles-browser.fixture.tsx");
  reachScript = await bundle("diagram-reach-browser.fixture.tsx");
  picturesScript = await bundle("diagram-pictures-browser.fixture.tsx");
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

/** Each fixture's script, its heading, and how many rectangles it draws. */
const FIXTURES = {
  styles: { script: () => script, heading: "Diagram styles", rects: 1 },
  reach: { script: () => reachScript, heading: "Diagram reach", rects: 5 },
  pictures: {
    script: () => picturesScript,
    heading: "Diagram pictures",
    rects: 29,
  },
};

async function open(
  engine: string,
  fixture: keyof typeof FIXTURES = "styles",
): Promise<{
  page: Page;
  outside: string[];
  ours: string[];
  errors: string[];
}> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({ reducedMotion: "reduce" });
  const outside: string[] = [];
  const ours: string[] = [];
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
    else if (url.startsWith(`${ORIGIN}/own-`)) ours.push(url);
  });
  await page.route(
    (url) =>
      !url.href.startsWith(ORIGIN) && !url.href.startsWith(BUNDLE_ORIGIN),
    (route) => route.fulfill({ status: 204, body: "" }),
  );
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/screens.js")
      return route.fulfill({
        contentType: "text/javascript",
        body: FIXTURES[fixture].script(),
      });
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
      });
    return route.fulfill({ status: 404, body: "" });
  });
  // The half-written interface's own picture, the last thing in its frame: its CSS has been read.
  const framed =
    fixture === "pictures"
      ? page.waitForRequest(`${ORIGIN}/own-frame.png`)
      : undefined;
  await page.goto(`${ORIGIN}/`);
  await page
    .getByRole("heading", { name: FIXTURES[fixture].heading })
    .waitFor();
  await page.waitForFunction(
    (count) =>
      document.querySelectorAll("section[aria-label] svg rect").length >= count,
    FIXTURES[fixture].rects,
    { timeout: 20_000 },
  );
  await framed;
  await still(page);
  return { page, outside, ours, errors };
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

/**
 * Styles that try to reach past the diagram another way (diagram-reach-browser.fixture.tsx): a
 * declaration hidden from the filter behind a quote in an unquoted `url()` or a line break in a
 * string, a font or an animation named inside `@media` or `@supports`, and an `<svg>` styled to
 * cover the window.
 */
describe.skipIf(!asked)("a Bot's SVG reaches nothing past itself", () => {
  for (const engine of engines) {
    test(`a declaration hidden behind a malformed url or string loads nothing, in ${engine}`, async () => {
      const { page, outside, errors } = await open(engine, "reach");
      try {
        await still(page);
        expect(outside).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`a font or an animation named in @media or @supports stays out of the page, in ${engine}`, async () => {
      const { page, errors } = await open(engine, "reach");
      try {
        const seen = await page.evaluate(async () => {
          await document.fonts.ready;
          const opacity = (id: string) =>
            getComputedStyle(document.getElementById(id) as HTMLElement)
              .opacity;
          return {
            families: [...document.fonts].map((font) =>
              font.family.replace(/["']/g, ""),
            ),
            fade: opacity("fade"),
            fadeTwo: opacity("fade-two"),
          };
        });
        expect(seen.families).not.toContain("ReachFace");
        expect(seen.families).not.toContain("ReachFaceTwo");
        // Paused at its start, an animation the page found would hold the text at opacity 0.
        expect(seen.fade).toBe("1");
        expect(seen.fadeTwo).toBe("1");
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`a diagram styled to cover the window stays in its own box, in ${engine}`, async () => {
      const { page, errors } = await open(engine, "reach");
      try {
        const seen = await page.evaluate(() => {
          const heading = document.querySelector("h1") as HTMLElement;
          const box = heading.getBoundingClientRect();
          const top = document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          );
          const cover = document.querySelector(
            'section[aria-label="Cover"] svg',
          ) as SVGSVGElement;
          const host = cover.parentElement as HTMLElement;
          const drawn = host.getBoundingClientRect();
          const corner = document.elementFromPoint(
            innerWidth - 2,
            innerHeight - 2,
          );
          return {
            atHeading: top === heading,
            hostAtTop: drawn.top > box.bottom - 1,
            cornerIsCover:
              corner?.closest('section[aria-label="Cover"]') !== null &&
              corner !== null &&
              !(
                drawn.left <= innerWidth - 2 &&
                drawn.right >= innerWidth - 2 &&
                drawn.top <= innerHeight - 2 &&
                drawn.bottom >= innerHeight - 2
              ),
          };
        });
        // What a person clicks on the heading is the heading, not the diagram laid over it.
        expect(seen.atHeading).toBe(true);
        expect(seen.hostAtTop).toBe(true);
        expect(seen.cornerIsCover).toBe(false);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }
});

/**
 * A picture's address the browser puts together itself (diagram-pictures-browser.fixture.tsx): a
 * custom property inside `image-set()` and the like is only filled in once the filter is done, so a
 * function that names a picture stays only when all of it can be read as ours.
 */
describe.skipIf(!asked)("a Bot's SVG names only pictures of ours", () => {
  for (const engine of engines) {
    test(`nothing the filter of before would take out is left in any form, in ${engine}`, async () => {
      const { page, errors } = await open(engine, "pictures");
      try {
        // Nothing the filter of before would have taken out is left in any form's CSS.
        const floor = await page.evaluate(() => {
          const { written, left } = window as unknown as {
            written: number;
            left: string[];
          };
          return { written, left };
        });
        expect(floor.written).toBeGreaterThan(100);
        expect(floor.left).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`a picture named through a custom property loads nothing, and ours draw, in ${engine}`, async () => {
      const { page, outside, ours, errors } = await open(engine, "pictures");
      try {
        const seen = await page.evaluate(() => {
          const ours = 'section[aria-label="Ours"] ';
          const ink = getComputedStyle(
            document.querySelector(`${ours}.ink`) as Element,
          );
          const data = document.querySelector(`${ours}.data`) as Element;
          return {
            fill: ink.fill,
            width: ink.strokeWidth,
            font: ink.fontFamily,
            data: getComputedStyle(data).backgroundImage,
          };
        });
        await still(page);
        expect([...new Set(outside)].sort()).toEqual([]);
        // A custom property in a colour, a size and a font still draws the diagram.
        expect(seen.fill).toBe("rgb(0, 128, 0)");
        expect(seen.width).toBe("6px");
        expect(seen.font).toBe("monospace");
        // And so do our own pictures and a data: one.
        expect(seen.data).toContain("data:image/gif");
        expect([...new Set(ours)].sort()).toEqual([
          `${ORIGIN}/own-fade.png`,
          `${ORIGIN}/own-frame.png`,
          `${ORIGIN}/own-set.png`,
          `${ORIGIN}/own-url.png`,
        ]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }
});
