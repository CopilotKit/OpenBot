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
 * The Chief of Staff's conversation in a real browser: the morning brief is its card, whole and in
 * the column, never a step or a JSON block, and an OpenBot step opened reads in words.
 *
 * Found in dogfooding (11 Dec 2026): the brief came as a step, "Openbot morning brief", opening to a
 * JSON block. Here: a brief this OpenBot holds (what needs the person, what is being handled), one it
 * no longer holds (drawn from what was said with it), and a look's step opened. Each card sits in the
 * transcript's column with nothing scrolling sideways, the reply's actions come under the card that
 * ends it, and nothing on the page is a code block. Light and dark, a phone's width and a laptop's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/morning-brief-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as morning-brief-<engine>-<theme>-<width>.png.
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
  { width: 390, height: 1400 },
  { width: 1280, height: 1400 },
];
type Theme = (typeof THEMES)[number];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "morning-brief-layout.fixture.tsx")],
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
    if (path === "/brief.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/brief.js"></script></body></html>`,
    });
  });
  await page.goto(ORIGIN);
  // Every brief drawn: the two held, as posted, and the one drawn from what was said with it.
  await page
    .locator('[data-slot="morning-brief-card"][data-state="posted"]')
    .nth(1)
    .waitFor({ timeout: 15_000 });
  await page
    .locator('[data-slot="morning-brief-card"][data-state="recorded"]')
    .waitFor({ timeout: 15_000 });
  // The look's step, opened as a person opens it.
  await page.evaluate(() => {
    for (const line of document.querySelectorAll("details")) line.open = true;
  });
  await style(page);
  // A step's own fold is drawn once its line is open: opened again, now that it is there.
  await page.evaluate(() => {
    for (const line of document.querySelectorAll("details")) line.open = true;
  });
  await page.getByText("Findings: Personal Assistant").waitFor();
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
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

/** Styles the classes the page draws now. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

describe.skipIf(!asked)("the morning brief in its conversation", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const where = `in ${engine}, ${theme}, ${window.width}px`;

        test(`each brief is its card, whole and in the column, with no JSON, ${where}`, async () => {
          const page = await open(engine, theme, window);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `morning-brief-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
            }
            const placed = await page.evaluate(() => {
              const column = document.querySelector("[data-transcript-column]");
              if (!column) throw new Error("no transcript column");
              const edge = column.getBoundingClientRect();
              const cards = [
                ...column.querySelectorAll<HTMLElement>(
                  '[role="region"][aria-label="Morning brief"]',
                ),
              ].map((card) => {
                const box = card.getBoundingClientRect();
                return {
                  state: card.dataset.state,
                  // Every line of words it shows, to hold it to saying each once.
                  lines: [...card.querySelectorAll("p, h3, li")]
                    .map((line) =>
                      (line.textContent ?? "").replace(/\s+/g, " ").trim(),
                    )
                    .filter(Boolean),
                  height: box.height,
                  inside:
                    box.left >= edge.left - 0.5 &&
                    box.right <= edge.right + 0.5,
                  bottom: box.bottom,
                };
              });
              const actions = [
                ...column.querySelectorAll<HTMLElement>("[data-reply-actions]"),
              ].map((element) => element.getBoundingClientRect().top);
              const scroller = column.closest(
                '[data-slot="message-scroller-viewport"]',
              );
              return {
                cards,
                actions,
                text: column.textContent ?? "",
                codeBlocks: [...column.querySelectorAll("pre, code")].filter(
                  (block) => (block.textContent ?? "").includes("{"),
                ).length,
                sideways: scroller
                  ? scroller.scrollWidth - scroller.clientWidth
                  : document.documentElement.scrollWidth - innerWidth,
              };
            });
            expect(placed.cards.map((card) => card.state)).toEqual([
              "recorded",
              "posted",
              "posted",
            ]);
            for (const card of placed.cards) {
              expect(card.inside).toBe(true);
              expect(card.height).toBeGreaterThan(80);
              // One statement, no echo: no line on a card says what another says.
              expect(new Set(card.lines).size).toBe(card.lines.length);
            }
            // The quiet brief says nothing needs you once, in its read, with no empty part under it.
            const quiet = placed.cards[2];
            expect(
              quiet?.lines.filter((line) => /needs you/i.test(line)),
            ).toHaveLength(1);
            // Each reply's actions come once, under the card that ends it, not between a line and
            // its card. (The first two briefs are one turn, as two said without a word between are.)
            const ends = [placed.cards[1], placed.cards[2]];
            expect(placed.actions).toHaveLength(ends.length);
            ends.forEach((card, index) => {
              const top = placed.actions[index] ?? 0;
              expect(top).toBeGreaterThanOrEqual((card?.bottom ?? 0) - 0.5);
              expect(top - (card?.bottom ?? 0)).toBeLessThan(64);
            });
            // The look's step opened reads in words; nothing on the page is JSON.
            expect(placed.text).toContain("Findings: Personal Assistant");
            expect(placed.text).not.toContain('"findings"');
            expect(placed.text).not.toMatch(/Openbot/);
            expect(placed.codeBlocks).toBe(0);
            expect(placed.sideways).toBeLessThanOrEqual(0);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
});
