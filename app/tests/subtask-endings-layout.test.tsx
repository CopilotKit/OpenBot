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
 * A turn the person stopped with four subtasks out, in a real browser: each row says how it really
 * ended, on one line, in the column, and only the one that failed wears the warning colour.
 *
 * FOUND ON OPENBOT CLOUD, 2026-12-10. The person pressed Send now while a Bot's eight subtasks were
 * out, and every row read "Didn't finish" in warning colour, the finished one, the one stopped while
 * it worked and the six that never started alike. Light and dark, a phone's width and a laptop's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/subtask-endings-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as subtask-endings-<engine>-<theme>-<width>.png.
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
// A secure context, as the app always is: a subagent's thread is found with `crypto.subtle`.
const ORIGIN = "https://openbot.test";
const THEMES = ["light", "dark"] as const;
const WINDOWS = [
  { width: 400, height: 860 },
  { width: 1280, height: 900 },
];
type Theme = (typeof THEMES)[number];

/** Each subtask's row, by the account it was asked about, and the word it must end on. */
const ROWS = [
  // Its model steps, counted from its whole thread: one step that made both calls the result
  // counted (`stepsCounted`, subtask-step.tsx: never the larger of two counts of different things).
  { account: "Birch Labs", says: /1 step$/, tone: "muted" },
  // However it ended, its count too: a row that worked ten minutes reads apart from one that never
  // began (subtask-step.tsx, "ITS STEPS, HOWEVER IT ENDED").
  { account: "Quill & Co", says: /Didn't finish · 1 step$/, tone: "warning" },
  { account: "Acme Robotics", says: /Stopped · 1 step$/, tone: "muted" },
  { account: "Northwind", says: /Not started$/, tone: "muted" },
] as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "subtask-endings-layout.fixture.tsx")],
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
    if (path === "/subtasks.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/subtasks.js"></script></body></html>`,
    });
  });
  await page.goto(ORIGIN);
  // The turn's folded line, opened as a person does to see its subtasks.
  const line = page.locator('[data-slot="worked-for"] summary').first();
  await line.waitFor({ timeout: 15_000 });
  await line.click();
  await page.getByText("Northwind", { exact: false }).first().waitFor();
  // The stopped ones' threads are read once, closed: wait for that read to settle.
  // clock: a look for something that may not come, so it stops looking after this long.
  await page
    .getByText(/Not started$/)
    .first()
    .waitFor({ timeout: 5_000 })
    .catch(() => undefined);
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

describe.skipIf(!asked)("a stopped turn's subtasks", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const where = `in ${engine}, ${theme}, ${window.width}px`;

        test(`each subtask says how it ended on one line in the column, and only the failure is in warning colour, ${where}`, async () => {
          const page = await open(engine, theme, window);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `subtask-endings-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
            }
            const rows = await page.evaluate(
              (accounts) => {
                const column = document.querySelector(
                  "[data-transcript-column]",
                );
                if (!column) throw new Error("no transcript column");
                const columnBox = column.getBoundingClientRect();
                const summaries = [
                  ...column.querySelectorAll<HTMLElement>(
                    "li > details > summary",
                  ),
                ];
                const warning = getComputedStyle(document.documentElement)
                  .getPropertyValue("--warning")
                  .trim();
                return accounts.map((account) => {
                  const summary = summaries.find((one) =>
                    one.textContent?.includes(account),
                  );
                  if (!summary) throw new Error(`no row for ${account}`);
                  const status = summary.querySelector<HTMLElement>(
                    ":scope > span:last-child > span:last-child",
                  );
                  const box = summary.getBoundingClientRect();
                  const statusBox = status?.getBoundingClientRect();
                  return {
                    account,
                    text: summary.textContent ?? "",
                    height: box.height,
                    inside:
                      box.left >= columnBox.left - 0.5 &&
                      box.right <= columnBox.right + 0.5,
                    statusShown:
                      !!statusBox &&
                      statusBox.width > 0 &&
                      statusBox.right <= columnBox.right + 0.5,
                    // The ending's word in the warning colour, its count in the line's own.
                    warning:
                      (status?.matches(".text-warning") === true ||
                        status?.querySelector(".text-warning") != null) &&
                      warning !== "",
                  };
                });
              },
              ROWS.map((row) => row.account),
            );
            for (const [index, row] of rows.entries()) {
              const expected = ROWS[index];
              expect({ account: row.account, text: row.text }).toEqual({
                account: row.account,
                text: expect.stringMatching(expected?.says ?? /$^/),
              });
              // One line, as every step's row is.
              expect(row.height).toBeGreaterThan(12);
              expect(row.height).toBeLessThan(32);
              expect(row.inside).toBe(true);
              expect(row.statusShown).toBe(true);
              expect({ account: row.account, warning: row.warning }).toEqual({
                account: row.account,
                warning: expected?.tone === "warning",
              });
            }
            const all = rows.map((row) => row.text).join("\n");
            expect(all.match(/Didn't finish/g)).toHaveLength(1);
            const sideways = await page.evaluate(() => {
              const scroller = document.querySelector(
                '[data-slot="message-scroller-viewport"]',
              );
              return scroller
                ? scroller.scrollWidth - scroller.clientWidth
                : document.documentElement.scrollWidth - innerWidth;
            });
            expect(sideways).toBeLessThanOrEqual(0);

            // Opened, the stopped and the never started say which they were, in a sentence.
            for (const account of ["Acme Robotics", "Northwind"])
              await page
                .locator("li > details > summary", { hasText: account })
                .click();
            await page
              .getByText("The turn was stopped before this subtask started.")
              .waitFor();
            await page
              .getByText("The turn was stopped while this subtask was working.")
              .waitFor();
            await style(page);
            await still(page);
            if (shots)
              await page.screenshot({
                path: join(
                  shots,
                  `subtask-endings-opened-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
          } finally {
            await page.close();
          }
        }, 60_000);
      }
});
