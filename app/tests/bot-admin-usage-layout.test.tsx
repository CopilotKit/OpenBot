import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { browserBuild } from "./browser-bundle";
import { test } from "./renderer-crash";

/**
 * Bot Admin's usage in a real browser, in the app's stylesheet, light and dark, at a laptop's width
 * and a phone's: a Bot's Activity tab (its stat cards, the conversations per day, Most active),
 * Bot Admin home's stats, and `get_bot_usage`'s cards in the chat column. Nothing scrolls sideways,
 * every tile and card is whole inside the window, a long name never runs under its count, and the
 * chart draws a bar for every day.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-admin-usage-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as bot-admin-usage-<engine>-<theme>-<width>.png.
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

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-admin-usage.fixture.tsx")],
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
  const dir = packageDir(name ?? id);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice((name ?? id).length)}`;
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
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
  theme: "light" | "dark",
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
    if (path === "/usage.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/usage.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .locator('[data-part="call-bot-usage-bot"] [data-bot-usage]')
    .waitFor({ state: "attached", timeout: 15_000 });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  // The charts take their size from the stylesheet, so their bars are drawn once it is in.
  await page
    .locator('[data-part="activity"] .recharts-bar-rectangle')
    .first()
    .waitFor({ timeout: 15_000 });
  return page;
}

type Drawn = {
  tiles: { name: string; inside: boolean; clear: boolean }[];
  bars: number;
  rows: { clear: boolean }[];
  inside: boolean;
};

function read(page: Page): Promise<Record<string, Drawn>> {
  return page.evaluate(() => {
    const out: Record<string, Drawn> = {};
    for (const part of document.querySelectorAll("[data-part]")) {
      const box = part.getBoundingClientRect();
      out[part.getAttribute("data-part") ?? ""] = {
        tiles: [...part.querySelectorAll('[data-slot="usage-tile"]')].map(
          (tile) => {
            const own = tile.getBoundingClientRect();
            // Its words stay inside it: nothing wider than the tile.
            const clear = [...tile.querySelectorAll("span,p")].every(
              (line) => line.getBoundingClientRect().right <= own.right + 0.5,
            );
            return {
              name: tile.getAttribute("aria-label") ?? "",
              inside:
                own.left >= box.left - 0.5 && own.right <= box.right + 0.5,
              clear,
            };
          },
        ),
        bars: part.querySelectorAll(".recharts-bar-rectangle").length,
        rows: [...part.querySelectorAll("[data-person],[data-bot]")].map(
          (row) => {
            const content = row
              .querySelector('[data-slot="item-content"]')
              ?.getBoundingClientRect();
            const actions = row
              .querySelector('[data-slot="item-actions"]')
              ?.getBoundingClientRect();
            return {
              clear:
                !!content && !!actions && content.right <= actions.left + 0.5,
            };
          },
        ),
        inside: box.left >= 0 && box.right <= innerWidth + 0.5,
      };
    }
    return out;
  }) as Promise<Record<string, Drawn>>;
}

describe.skipIf(!asked)("Bot Admin's usage", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`lays out whole, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `bot-admin-usage-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            const parts = await read(page);
            for (const drawn of Object.values(parts)) {
              expect(drawn.inside).toBe(true);
              for (const tile of drawn.tiles) {
                expect(tile.inside).toBe(true);
                expect(tile.clear).toBe(true);
              }
              for (const row of drawn.rows) expect(row.clear).toBe(true);
            }
            const activity = parts.activity;
            expect(activity?.tiles.map((tile) => tile.name)).toEqual([
              "Conversations",
              "People using it",
              "Runs",
              "Routine and trigger runs",
              "Estimated spend",
            ]);
            expect(activity?.bars).toBe(30);
            expect(activity?.rows).toHaveLength(5);
            expect(parts["home-stats"]?.tiles.map((tile) => tile.name)).toEqual(
              ["Bots", "Conversations", "Estimated spend", "People using bots"],
            );
            expect(parts["call-bot-usage-bot"]?.bars).toBe(7);
            expect(parts["call-bot-usage-organization"]?.rows).toHaveLength(2);
          } finally {
            await page.close();
          }
        }, 90_000);
});
