import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { ownBrowsersAsked } from "./browser-engines";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { danglingSeparators } from "./dangling-separators";
import { test } from "./renderer-crash";

/**
 * No line of small facts joined by "·" starts or ends a line with one, on every screen that draws
 * such a line: a Needs you board row, a next step in a conversation, a web search's sources and the
 * box for answering a Bot's question. (The learned/ folder and its cards are held to the same check in
 * settings-tool-cards-learned-layout.test.tsx.)
 *
 * FOUND 16 Dec at 390px on a learned-skill card: "Learned · by Deal Desk ·" with the next fact on the
 * line below. Every one of these lines drew its own "·" between parts, so wherever the line wrapped, a
 * separator was left at the end of a line. They all join with MetaLine now.
 *
 * Rendered in real browsers, because where a line wraps is the browser's layout to decide.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/meta-line-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each width, light and dark, in each browser, as
 * meta-line-<screen>-<browser>-<width>-<theme>.png.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";

/** A phone, and OpenBot Desktop's default window less its sidebar. */
const WIDTHS = { phone: 390, chat: 650 } as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "meta-line-layout.fixture.tsx")],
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

let script: string;
const sheets = new Map<string, string>();
const browsers: { name: string; browser: Browser }[] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  const launch = async (name: string, type: BrowserType, channel?: string) => {
    try {
      browsers.push({
        name,
        browser: await type.launch(channel ? { channel } : {}),
      });
    } catch (error) {
      // WebKit is looked at where it is installed; Chromium is required.
      if (name === "chromium") throw error;
      console.warn(`${name} not installed, skipped: ${String(error)}`);
    }
  };
  await launch("chromium", playwright.chromium, "chromium");
  await launch("webkit", playwright.webkit);
});

afterAll(async () => {
  for (const { browser } of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  browser: Browser,
  width: number,
  theme: "light" | "dark",
  answering: boolean,
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    deviceScaleFactor: 2,
    timezoneId: "UTC",
  });
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  await page.clock.setFixedTime(DRAWN_AT);
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
      });
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // Nothing else is served: every read the screens make is already in the page's cache.
    return route.fulfill({ status: 404, json: { detail: "Not found." } });
  });
  await page.goto(`${ORIGIN}/?width=${width}${answering ? "&answering" : ""}`);
  await page.getByText("Open contoso-enterprise.lightning.force.com").waitFor();
  if (answering) await page.getByRole("dialog").waitFor();
  const key = answering ? "answering" : "screens";
  let sheet = sheets.get(key);
  if (!sheet) {
    const classes = await page.evaluate(() => [
      ...new Set(
        [...document.querySelectorAll("[class]")].flatMap((element) => [
          ...element.classList,
        ]),
      ),
    ]);
    sheet = await stylesheet([...classes, "bg-background", "text-foreground"]);
    sheets.set(key, sheet);
  }
  await page.addStyleTag({ content: sheet });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => setTimeout(done, 100)),
        ),
      ),
  );
  return page;
}

/** Whether any of the page's lines of facts wraps onto a second line. */
async function wrapped(page: Page, screen: string): Promise<boolean> {
  return page.evaluate(
    (name) =>
      [
        ...document.querySelectorAll(
          name === "answering"
            ? "[role=dialog] [data-meta-line]"
            : `[data-screen=${name}] [data-meta-line]`,
        ),
      ].some((line) => {
        const tops = new Set(
          [...line.querySelectorAll("[data-meta-separator]")].map((separator) =>
            Math.round(separator.getBoundingClientRect().top),
          ),
        );
        return tops.size > 1;
      }),
    screen,
  );
}

describe.skipIf(!asked)('a line of facts joined by "·"', () => {
  for (const [label, width] of Object.entries(WIDTHS))
    for (const answering of [false, true])
      test(`${answering ? "in the answer box" : "on a board row, a next step and a search's sources"}, at ${label} width (${width}px), never leaves a "·" at either end of a line`, async () => {
        for (const { name, browser } of browsers)
          for (const theme of ["light", "dark"] as const) {
            const page = await open(browser, width, theme, answering);
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `meta-line-${answering ? "answering" : "screens"}-${name}-${width}-${theme}.png`,
                  ),
                  fullPage: true,
                });
              }
              expect({
                browser: name,
                theme,
                dangling: await page.evaluate(danglingSeparators),
              }).toEqual({ browser: name, theme, dangling: [] });
              // Each screen drew its line, so the check above wasn't looking at nothing.
              const screens = answering
                ? ["answering"]
                : ["board-row", "next-step", "research-results"];
              for (const screen of screens) {
                const shown = await page
                  .locator(
                    screen === "answering"
                      ? "[role=dialog] [data-meta-line]"
                      : `[data-screen=${screen}] [data-meta-line]`,
                  )
                  .count();
                expect({ browser: name, screen, shown: shown > 0 }).toEqual({
                  browser: name,
                  screen,
                  shown: true,
                });
              }
              // At a phone's width the long lines do wrap, so the check above saw a wrapped line.
              if (width === WIDTHS.phone && !answering)
                expect({
                  browser: name,
                  wraps: (
                    await Promise.all(
                      ["board-row", "next-step"].map((screen) =>
                        wrapped(page, screen),
                      ),
                    )
                  ).every(Boolean),
                }).toEqual({ browser: name, wraps: true });
            } finally {
              await page.close();
            }
          }
      }, 120_000);
});
