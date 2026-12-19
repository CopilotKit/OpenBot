import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A Bot's reads of its browser's log, opened, in a real browser: the console's card, the requests' card and one
 * request's card each stand whole inside the conversation's column, their rows stacked, with nothing pushing the page
 * sideways, on a phone's width and a laptop's, light and dark.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/browser-log-step-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each is saved as browser-log-step-<engine>-<theme>-<width>.png.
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

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const THEMES = ["light", "dark"] as const;
const WINDOWS = [
  { width: 390, height: 844 },
  { width: 1280, height: 900 },
];
type Theme = (typeof THEMES)[number];
const CARDS = ["The page's console", "The page's requests", "One request"];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "browser-log-step-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [marksPlugin],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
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

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** Styles the classes the page draws now. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

/** Until nothing on the page is moving, endless shimmers aside. */
async function still(page: Page) {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== "running" ||
          animation.timeline !== document.timeline ||
          animation.effect?.getComputedTiming().endTime ===
            Number.POSITIVE_INFINITY,
      ),
  );
}

async function open(
  engine: string,
  theme: Theme,
  window: { width: number; height: number },
): Promise<Page> {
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
    if (path === "/log.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/log.js"></script></body></html>`,
    });
  });
  await page.goto(ORIGIN);
  // The finished turn's line of work, opened where its steps fold under one, then each of its steps.
  const worked = page.locator('[data-slot="worked-for"] summary').first();
  const first = page.locator("summary", { hasText: "Read the page's console" });
  await worked.or(first).first().waitFor({ timeout: 15_000 });
  if (!(await first.first().isVisible())) await worked.click();
  for (const label of [
    "Read the page's console",
    "Checked the page's requests",
    "Read a request",
  ])
    await page.locator("summary", { hasText: label }).first().click();
  await page
    .getByRole("region", { name: "One request" })
    .waitFor({ timeout: 15_000 });
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

describe.skipIf(!asked)("a Bot's reads of its browser's log, opened", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const where = `in ${engine}, ${theme}, ${window.width}px`;

        test(`each card stands whole in the column, rows stacked, ${where}`, async () => {
          const page = await open(engine, theme, window);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `browser-log-step-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
              // And the whole turn at once, in a window tall enough to hold every card.
              await page.setViewportSize({ width: window.width, height: 2600 });
              await still(page);
              await page.screenshot({
                path: join(
                  shots,
                  `browser-log-step-${engine}-${theme}-${window.width}-whole.png`,
                ),
              });
              await page.setViewportSize(window);
              await still(page);
            }
            const laid = await page.evaluate((names) => {
              const column = document.querySelector("[data-transcript-column]");
              if (!column) throw new Error("no transcript column");
              const edge = column.getBoundingClientRect();
              const scroller = column.closest(
                '[data-slot="message-scroller-viewport"]',
              );
              return {
                cards: names.map((name) => {
                  const card = column.querySelector(
                    `section[aria-label="${name}"]`,
                  );
                  if (!card) throw new Error(`no ${name}`);
                  const box = card.getBoundingClientRect();
                  const rows = [...card.querySelectorAll("li")].map((row) => {
                    const own = row.getBoundingClientRect();
                    return {
                      inside:
                        own.left >= box.left - 0.5 &&
                        own.right <= box.right + 0.5,
                    };
                  });
                  return {
                    name,
                    height: box.height,
                    inside:
                      box.left >= edge.left - 0.5 &&
                      box.right <= edge.right + 0.5,
                    rows,
                  };
                }),
                sideways: scroller
                  ? scroller.scrollWidth - scroller.clientWidth
                  : document.documentElement.scrollWidth - innerWidth,
              };
            }, CARDS);
            for (const card of laid.cards) {
              expect({ name: card.name, inside: card.inside }).toEqual({
                name: card.name,
                inside: true,
              });
              expect(card.height).toBeGreaterThan(40);
              for (const row of card.rows) expect(row.inside).toBe(true);
            }
            // The console's four messages and the four requests, each its own row.
            expect(laid.cards[0]?.rows).toHaveLength(4);
            expect(laid.cards[1]?.rows).toHaveLength(4);
            expect(laid.sideways).toBeLessThanOrEqual(0);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
});
