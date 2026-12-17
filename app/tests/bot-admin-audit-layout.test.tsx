import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { browserBuild } from "./browser-bundle";
import { test } from "./renderer-crash";

/**
 * Bot Admin's audit log and traces in a real browser, in the app's stylesheet, light and dark, at a
 * laptop's width and a phone's: a Bot's Activity tab with its Audit log, the tab with a run's trace
 * open and a step opened to its Input and Output, and `get_bot_audit_log`'s cards in the chat column.
 * Nothing scrolls sideways, every row keeps its time and View trace beside its sentence or under it,
 * never on top of it and never past the row's edge, and every step's bar stays inside its track.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-admin-audit-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as bot-admin-audit-<engine>-<theme>-<width>.png.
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
/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-admin-audit.fixture.tsx")],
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
    timezoneId: "UTC",
  });
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  await page.clock.setFixedTime(DRAWN_AT);
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/audit.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/audit.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .locator('[data-part="call-bot-audit-trace"] [data-bot-audit]')
    .waitFor({ state: "attached", timeout: 15_000 });
  await page
    .locator('[data-part="trace"] [data-step="model"] button')
    .first()
    .click();
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  return page;
}

type Drawn = {
  inside: boolean;
  rows: { clear: boolean }[];
  bars: { inside: boolean }[];
  steps: number;
};

function read(page: Page): Promise<Record<string, Drawn>> {
  return page.evaluate(() => {
    const out: Record<string, Drawn> = {};
    for (const part of document.querySelectorAll("[data-part]")) {
      const box = part.getBoundingClientRect();
      out[part.getAttribute("data-part") ?? ""] = {
        inside: box.left >= 0 && box.right <= innerWidth + 0.5,
        // A row's sentence never runs under its time and View trace.
        rows: [...part.querySelectorAll('[data-slot="item"]')].map((row) => {
          const content = row
            .querySelector('[data-slot="item-content"]')
            ?.getBoundingClientRect();
          const actions = row
            .querySelector('[data-slot="item-actions"]')
            ?.getBoundingClientRect();
          const own = row.getBoundingClientRect();
          return {
            clear:
              (!content ||
                !actions ||
                content.right <= actions.left + 0.5 ||
                content.bottom <= actions.top + 0.5) &&
              // FOUND AT 390PX: View trace ran past the card's edge, cut off.
              (!actions || actions.right <= own.right + 0.5),
          };
        }),
        // Each step's bar inside its track.
        bars: [...part.querySelectorAll("[data-step] .relative")].map(
          (track) => {
            const outer = track.getBoundingClientRect();
            const bar = track.firstElementChild?.getBoundingClientRect();
            return {
              inside:
                !!bar &&
                bar.left >= outer.left - 0.5 &&
                bar.right <= outer.right + 0.5,
            };
          },
        ),
        steps: part.querySelectorAll("[data-step]").length,
      };
    }
    return out;
  }) as Promise<Record<string, Drawn>>;
}

describe.skipIf(!asked)("Bot Admin's audit log and traces", () => {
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
                  `bot-admin-audit-${engine}-${theme}-${window.width}.png`,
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
              for (const row of drawn.rows) expect(row.clear).toBe(true);
              for (const bar of drawn.bars) expect(bar.inside).toBe(true);
            }
            expect(parts.activity?.rows.length).toBeGreaterThanOrEqual(5);
            expect(parts.trace?.steps).toBe(6);
            expect(parts["call-bot-audit-trace"]?.steps).toBe(2);
          } finally {
            await page.close();
          }
        }, 90_000);
});
