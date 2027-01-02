import { afterAll, beforeAll, describe, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { oklchToRgb, type Rgb } from "../../tokens/src/color";
import { ADDED } from "../../tokens/src/redesign";
import { scheme } from "../../tokens/src/scheme";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines, ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { style } from "./page-style";
import { test } from "./renderer-crash";

/**
 * A destructive row in a menu (Delete, Leave, Remove) is drawn in the new design's `alert`, its words
 * and its icon, in light and dark, and in the scheme's `destructive` outside the new design
 * (docs/design-system.md, "Tokens": `alert` is "Delete and other destructive actions in a menu or
 * row ... read as `destructive` outside it"). The shared primitives carry it, the dropdown menu and
 * the context menu, at rest and under the pointer, so no menu sets it for itself.
 *
 * SEEN IN THE NEW DESIGN: every web menu's Delete was the scheme's red while the design draws it in
 * its orange-red, and two menus (a conversation's options, a Bot folder's) each fixed it in a
 * stylesheet of their own; every other menu stayed red.
 *
 * Measured on what the browser resolves: each row's computed color, drawn on a canvas, against the
 * token's value from the token source.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/menu-alert-browser.test.ts
 *
 * With OPENBOT_APP_SHOTS=<dir> each open menu is saved as menu-alert-<engine>-<design>-<theme>-<menu>.png.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;
const ORIGIN = "http://openbot.test";
const THEMES = ["light", "dark"] as const;
const DESIGNS = ["new", "today"] as const;
const MENUS = ["dropdown", "context"] as const;
/** A resolved color is whole 8-bit channels, and an OKLCH value converts with rounding. */
const CHANNEL = 3;

function expected(
  design: (typeof DESIGNS)[number],
  theme: (typeof THEMES)[number],
): Rgb {
  const alert = ADDED.alert;
  if (!alert) throw new Error("no alert token");
  return oklchToRgb(
    design === "new" ? alert[theme] : scheme[theme].destructive,
  );
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "menu-alert.fixture.tsx")],
    target: "browser",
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

let script = "";
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  await Promise.all(browsers.map(([, browser]) => browser.close()));
}, BROWSER_TEARDOWN_MS);

/** An element's computed text color, as sRGB, resolved by the browser's own canvas. */
function textColor(target: Locator): Promise<Rgb> {
  return target.evaluate((element) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2d context");
    context.fillStyle = getComputedStyle(element).color;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    return { r: r ?? 0, g: g ?? 0, b: b ?? 0, alpha: 1 };
  });
}

function off(seen: Rgb, want: Rgb): number {
  return Math.max(
    Math.abs(seen.r - want.r),
    Math.abs(seen.g - want.g),
    Math.abs(seen.b - want.b),
  );
}

async function open(
  browser: Browser,
  design: (typeof DESIGNS)[number],
  theme: (typeof THEMES)[number],
  menu: (typeof MENUS)[number],
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width: 480, height: 360 },
    reducedMotion: "reduce",
    colorScheme: theme,
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    const redesign = design === "new" ? " data-redesign" : "";
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}"${redesign} style="color-scheme: ${theme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?menu=${menu}`, {
    waitUntil: "domcontentloaded",
  });
  if (menu === "context") {
    const area = page.locator('[data-probe="context area"]');
    await area.waitFor();
    await style(page);
    await area.click({ button: "right", position: { x: 20, y: 20 } });
  }
  await page.getByRole("menu").waitFor();
  await style(page);
  return page;
}

describe.skipIf(!asked)("a destructive row in a menu", () => {
  for (const name of ["chromium", "webkit"] as const)
    for (const design of DESIGNS)
      for (const theme of THEMES)
        test(`in ${name}, the ${design} design, ${theme}: the destructive row is its token, the others are not`, async () => {
          const browser = browsers.find(([engine]) => engine === name)?.[1];
          if (!browser) return;
          const want = expected(design, theme);
          const found: string[] = [];
          for (const menu of MENUS) {
            const page = await open(browser, design, theme, menu);
            try {
              const row = page.getByRole("menuitem", { name: "Delete group" });
              const other = page.getByRole("menuitem", { name: "Rename" });
              const read = async (state: string) => {
                const words = await textColor(row);
                const icon = await textColor(row.locator("svg"));
                found.push(
                  `${menu} ${state} words ${off(words, want)}`,
                  `${menu} ${state} icon ${off(icon, want)}`,
                );
              };
              await read("at rest");
              // A plain row is not the destructive color.
              expect(off(await textColor(other), want)).toBeGreaterThan(
                CHANNEL,
              );
              await row.hover();
              await style(page);
              await read("under the pointer");
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `menu-alert-${name}-${design}-${theme}-${menu}.png`,
                  ),
                });
              }
            } finally {
              await page.close();
            }
          }
          // Each channel within rounding of the token, for every row read.
          expect(found.length).toBe(8);
          expect(
            found.filter((each) => Number(each.split(" ").pop()) > CHANNEL),
          ).toEqual([]);
        }, 120_000);
});
