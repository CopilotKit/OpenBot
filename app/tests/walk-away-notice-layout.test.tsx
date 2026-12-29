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
 * A routine's turn that met an app with nobody there to answer, in a real browser: OpenBot's notice
 * stands in the column where the step was, its button inside it, nothing running off the side, and
 * the Bot's answer under it. The same turn as a run a person watched draws the card, for comparison.
 * Light and dark, a phone's width and a laptop's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/walk-away-notice-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as walk-away-<run>-<engine>-<theme>-<width>.png.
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

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "walk-away-notice-layout.fixture.tsx")],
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

async function open(
  engine: string,
  theme: Theme,
  window: { width: number; height: number },
  run: "walk-away" | "watched",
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
    if (path === "/walk-away.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/walk-away.js"></script></body></html>`,
    });
  });
  await page.goto(run === "watched" ? `${ORIGIN}/?run=watched` : ORIGIN);
  // Drawn once the app's live state is read and its step is on it.
  await page
    .locator("[data-app-access][data-state] button")
    .first()
    .waitFor({ timeout: 15_000 });
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await style(page);
  return page;
}

/** Styles the classes the page draws now, and ends every motion. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => {
    for (const motion of document.getAnimations()) {
      if (Number.isFinite(Number(motion.effect?.getComputedTiming().endTime)))
        motion.finish();
      else motion.cancel();
    }
  });
}

/** Where the app's notice or card sits in the transcript column, and what it is. */
function placed(page: Page) {
  return page.evaluate(() => {
    const column = document.querySelector("[data-transcript-column]");
    const shown = document.querySelector("[data-app-access]");
    if (!column || !shown) throw new Error("nothing drawn");
    const columnBox = column.getBoundingClientRect();
    const box = shown.getBoundingClientRect();
    const button = shown.querySelector("button")?.getBoundingClientRect();
    const answer = [...column.querySelectorAll("p")].find((p) =>
      p.textContent?.startsWith("I couldn't read yesterday's meetings"),
    );
    const scroller = column.closest('[data-slot="message-scroller-viewport"]');
    return {
      role: shown.getAttribute("role"),
      carriedOn: shown.hasAttribute("data-carried-on"),
      folded: shown.closest("details:not([open])") !== null,
      height: box.height,
      inside:
        box.left >= columnBox.left - 0.5 && box.right <= columnBox.right + 0.5,
      buttonInside:
        button !== undefined &&
        button.left >= box.left - 1 &&
        button.right <= box.right + 1 &&
        button.bottom <= box.bottom + 1,
      answerBelow:
        answer !== undefined &&
        answer.getBoundingClientRect().top >= box.bottom,
      sideways: scroller
        ? scroller.scrollWidth - scroller.clientWidth
        : document.documentElement.scrollWidth - innerWidth,
    };
  });
}

describe.skipIf(!asked)("a walk-away run's notice, in the transcript", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS)
        for (const run of ["walk-away", "watched"] as const) {
          const where = `${run}, in ${engine}, ${theme}, ${window.width}px`;
          test(`the app's ${run === "watched" ? "card" : "notice"} stands whole in the column, ${where}`, async () => {
            const page = await open(engine, theme, window, run);
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `walk-away-${run}-${engine}-${theme}-${window.width}.png`,
                  ),
                  fullPage: true,
                });
              }
              const at = await placed(page);
              expect(at.role).toBe(run === "watched" ? null : "note");
              expect(at.carriedOn).toBe(run !== "watched");
              expect(at.folded).toBe(false);
              expect(at.height).toBeGreaterThan(0);
              expect(at.inside).toBe(true);
              expect(at.buttonInside).toBe(true);
              expect(at.answerBelow).toBe(true);
              expect(at.sideways).toBeLessThanOrEqual(0);
            } finally {
              await page.close();
            }
          }, 60_000);
        }
});
