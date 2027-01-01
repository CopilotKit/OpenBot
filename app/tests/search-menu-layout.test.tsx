import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * The new design's search menu holds the design's frame (scenes `search` and `filterSearch`), in
 * light and dark, on a desktop and on a phone: the glass desk 564 wide and 14% of the screen down,
 * the 58px lookup, the rows at their heights, the filters under the lookup, and on a phone the whole
 * screen.
 *
 * Drawn in a real browser (search-menu-layout.fixture.tsx).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/search-menu-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=webkit for WebKit. With OPENBOT_APP_SHOTS=<dir> each
 * scene is saved as <scene>-<engine>-<theme>-<width>.png.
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

/*
 * The design's measures (geometry.js; prototype.html CSS for the rows):
 * - scene search, desktop: `#desk` 438,126 564 wide; filterSearch: the same, 720 tall at most (80dvh).
 * - scenes search and filterSearch, phone: `#desk` 0,0 390x844.
 * - `.lookup` 58 tall; `#desk .wRow` 38 at least (two lines: 9 + 20.25 + 2 + 18 + 9 = 58);
 *   on a phone `.wRow` 48 at least.
 */
const DESK = { x: 438, y: 126, width: 564, maxHeight: 720 };
const LOOKUP = 58;
const ROW = 38;
const TWO_LINE_ROW = 58;
const PHONE_ROW = 48;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "search-menu-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

const browsers = new Map<string, Browser>();
let script: string;
const css = new Map<number, string>();

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
  theme: Theme,
  window: Window,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    hasTouch: window === PHONE,
    isMobile: window === PHONE && engine === "chromium",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator("[data-search-menu] [role=option]").first().waitFor();
  let sheet = css.get(window.width);
  if (!sheet) {
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    sheet = await stylesheet([...new Set(classes)]);
    css.set(window.width, sheet);
  }
  await page.addStyleTag({ content: sheet });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} is not drawn`);
  return found;
};

const heights = (page: Page, selector: string) =>
  page
    .locator(selector)
    .evaluateAll((all) =>
      all.map((one) => Math.round(one.getBoundingClientRect().height)),
    );

describe.skipIf(!asked)("the new design's search menu", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const size of [WIDE, PHONE])
        test(`in ${engine}, ${theme}, ${size.width}px`, async () => {
          const page = await open(engine, theme, size);
          const phone = size === PHONE;
          try {
            // Scene search: the four recent conversations, then the actions.
            await expectSettled(() =>
              page.locator("[data-search-menu] [role=option]").count(),
            ).toBeGreaterThan(8);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `search-${engine}-${theme}-${size.width}.png`,
                ),
              });
            }
            const desk = await box(page, "[data-search-menu]");
            if (phone) {
              expect(desk).toEqual({ x: 0, y: 0, width: 390, height: 844 });
            } else {
              expect(Math.round(desk.x)).toBe(DESK.x);
              expect(Math.round(desk.y)).toBe(DESK.y);
              expect(Math.round(desk.width)).toBe(DESK.width);
              expect(desk.height).toBeLessThanOrEqual(DESK.maxHeight);
            }
            const lookup = await box(page, ".search-menu-lookup");
            expect(Math.round(lookup.height)).toBe(LOOKUP);
            const rows = await heights(page, ".search-menu-row");
            const least = phone ? PHONE_ROW : ROW;
            for (const height of rows)
              expect(height).toBeGreaterThanOrEqual(least);
            // A conversation's row has two lines, its name and its Bot.
            if (!phone) expect(rows[0]).toBe(TWO_LINE_ROW);
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);

            // Scene filterSearch: the filters open right under the lookup.
            await page
              .getByRole("button", { name: "Filter conversations" })
              .click();
            await still(page);
            if (shots)
              await page.screenshot({
                path: join(
                  shots,
                  `filterSearch-${engine}-${theme}-${size.width}.png`,
                ),
              });
            const facets = await box(page, ".search-menu-facets");
            expect(Math.round(facets.y)).toBe(
              Math.round(lookup.y + lookup.height),
            );
            const opened = await box(page, "[data-search-menu]");
            if (phone)
              expect(opened).toEqual({ x: 0, y: 0, width: 390, height: 844 });
            else {
              expect(Math.round(opened.y)).toBe(DESK.y);
              expect(opened.height).toBeLessThanOrEqual(DESK.maxHeight);
            }
            // Every choice inside the desk, none cut off at its edge.
            const cut = await page
              .locator(".search-menu-facets :is(button, select, label)")
              .evaluateAll(
                (all, edge) =>
                  all
                    .filter((one) => {
                      const rect = one.getBoundingClientRect();
                      return rect.right > edge + 0.5 || rect.left < -0.5;
                    })
                    .map((one) => one.textContent),
                opened.x + opened.width,
              );
            expect(cut).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);
});
