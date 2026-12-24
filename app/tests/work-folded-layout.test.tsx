import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A Bot's work, folded in a real conversation in a real browser, and nothing else.
 *
 * Reported from OpenBot Cloud: asked for the day's top five articles on a news site, a Bot ran one
 * command, and the conversation drew it in a terminal card with every line it printed, so the answer
 * sat below a screen of raw output. Here the transcript the app draws holds a browsing run, three
 * commands on the Bot's computer, a Gmail run, a file the Bot sent, its answer and an approval it is
 * waiting for. The work is one folded line, as a run of tool steps is, commands and all; the file,
 * the answer and the approval are in view, whole, as before. The line opens to each step, and a
 * command's row to its terminal block. While a command runs, the line shimmers and names it. The
 * Computer panel's activity beside the conversation, the side rail, still shows every command with
 * what it printed. In the app's stylesheet, light and dark, at a laptop's width and a phone's:
 * nothing scrolls sideways.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/work-folded-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each state is saved as work-<state>-<engine>-<theme>-<width>.png.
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
    entrypoints: [join(import.meta.dir, "work-folded-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

type Window = { width: number; height: number };

async function open(
  engine: string,
  theme: "light" | "dark",
  window: Window,
  state: "done" | "running",
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    // The finished conversation holds still for its picture; the running one shows its shimmer.
    reducedMotion: state === "running" ? "no-preference" : "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/work.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/work.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?state=${state}`);
  await page
    .getByRole("region", { name: "Conversation" })
    .waitFor({ timeout: 15_000 });
  // The work's one line, and beside it the side rail's commands. What the line holds is drawn only
  // once it is opened (`useDrawnOnceOpened`, tool-line.tsx, #2782).
  await page
    .locator("summary", {
      hasText: state === "done" ? WORK_LINE : "Running a command…",
    })
    .waitFor({ timeout: 15_000 });
  await page
    .locator('aside[aria-label="Computer activity"] section[aria-label="Ran"]')
    .first()
    .waitFor({ state: "attached", timeout: 15_000 });
  if (state === "done")
    await page
      .getByRole("region", { name: "Waiting for your approval" })
      .waitFor({ timeout: 15_000 });
  await style(page);
  return page;
}

/** The app's stylesheet for every class now on the page, again once a line is opened, and its fonts. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await page.evaluate(() => document.fonts.ready);
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

/** Whether what holds this element is a fold, and whether that fold is open. */
function foldOf(page: Page, selector: string) {
  return page.$$eval(selector, (elements) =>
    elements.map((element) => {
      const fold = element.closest("details");
      return fold ? (fold.open ? "open" : "folded") : "in view";
    }),
  );
}

const WINDOWS: Window[] = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

/** The line that folds the whole run of the Bot's work, by what it says. */
const WORK_LINE = "Worked through 7 steps";

describe.skipIf(!asked)("a Bot's work in a conversation", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of WINDOWS) {
        const name = `${engine}-${theme}-${window.width}`;

        test(`is one folded line, commands and all, and everything for the person is in view, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window, "done");
          try {
            await shoot(page, `work-done-${name}`);
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            const conversation = page.getByRole("region", {
              name: "Conversation",
            });
            const rail = page.getByRole("complementary", {
              name: "Computer activity",
            });

            // The work: one line saying what was done, folded, with none of its detail on screen.
            const work = conversation.locator("summary", {
              hasText: WORK_LINE,
            });
            await expectSettled(() => work.count()).toBe(1);
            await expectSettled(() => work.isVisible()).toBe(true);
            // Folded, the line draws none of what it holds (`useDrawnOnceOpened`, #2782): no command's
            // card is out of a fold.
            expect(
              (
                await foldOf(
                  page,
                  'section[aria-label="Conversation"] section[aria-label="Ran a command"]',
                )
              ).filter((fold) => fold !== "folded"),
            ).toEqual([]);
            // No step has a line of its own: each is a row of that line, and folded with it.
            const rows = conversation.getByText("Ran a command", {
              exact: true,
            });
            for (const row of await rows.all())
              await expectSettled(() => row.isVisible()).toBe(false);
            // Nor is anything a command printed.
            for (const printed of [
              "debug: fetched page 20",
              "6 top-articles.csv",
            ]) {
              const output = conversation.getByText(printed);
              for (const shown of await output.all())
                await expectSettled(() => shown.isVisible()).toBe(false);
            }

            // The side rail still shows every command and what it printed, in full view.
            expect(
              await foldOf(
                page,
                'aside[aria-label="Computer activity"] section[aria-label="Ran"]',
              ),
            ).toEqual(["in view", "in view", "in view"]);
            for (const shown of [
              "debug: fetched page 20",
              "Wrote 5 rows to top-articles.csv",
              "6 top-articles.csv",
            ])
              await expectSettled(() =>
                rail.getByText(shown).first().isVisible(),
              ).toBe(true);

            // For the person: the answer, the file and the approval, whole and not behind a fold.
            await expectSettled(() =>
              page
                .getByText("The Price You Pay for Passion")
                .first()
                .isVisible(),
            ).toBe(true);
            expect(
              await foldOf(
                page,
                '[aria-label="File from the Bot: top-articles.csv"]',
              ),
            ).toEqual(["in view"]);
            await expectSettled(() =>
              page
                .getByRole("figure", {
                  name: "File from the Bot: top-articles.csv",
                })
                .isVisible(),
            ).toBe(true);
            expect(
              await foldOf(page, '[aria-label="Waiting for your approval"]'),
            ).toEqual(["in view"]);
            await expectSettled(() =>
              page
                .getByRole("region", { name: "Waiting for your approval" })
                .isVisible(),
            ).toBe(true);

            // Opened, the line lists each step, a command as one row naming what ran.
            await work.click();
            const commands = conversation.locator("summary", {
              hasText: "Ran a command",
            });
            await commands.first().waitFor();
            await style(page);
            await expectSettled(() => commands.count()).toBe(3);
            for (const row of await commands.all())
              await expectSettled(() => row.isVisible()).toBe(true);
            await shoot(page, `work-listed-${name}`);

            // And a command's row opens to its terminal block as it always was, inside the column.
            await conversation
              .locator("summary", { hasText: "wc -l top-articles.csv" })
              .click();
            await conversation
              .locator("summary", { hasText: "curl -s" })
              .click();
            const blocks = conversation.getByRole("region", {
              name: "Ran a command",
            });
            await blocks.first().waitFor();
            await style(page);
            const block = blocks.first();
            await expectSettled(() => block.isVisible()).toBe(true);
            await expectSettled(() => block.textContent()).toContain("Exit 0");
            await expectSettled(() =>
              block.getByText("debug: fetched page 20").isVisible(),
            ).toBe(true);
            await expectSettled(() =>
              conversation.getByText("6 top-articles.csv").isVisible(),
            ).toBe(true);
            for (const opened of await blocks.all()) {
              if (!(await opened.isVisible())) continue;
              const box = await opened.boundingBox();
              expect((box?.x ?? -1) >= 0).toBe(true);
              expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
                window.width + 0.5,
              );
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            await shoot(page, `work-opened-${name}`);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`shimmers on the work's line and names the command while it runs, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window, "running");
          try {
            // The rows' entrances over, and the band caught part-way across, for the picture.
            await page.evaluate(() =>
              Promise.all(
                document
                  .getAnimations()
                  .filter(
                    (animation) =>
                      animation.effect?.getComputedTiming().iterations !==
                        Number.POSITIVE_INFINITY &&
                      animation.timeline === document.timeline,
                  )
                  .map((animation) => animation.finished),
              ),
            );
            await page.evaluate(() => {
              for (const line of document.querySelectorAll(
                ".tool-line-running",
              ))
                for (const animation of line.getAnimations()) {
                  animation.pause();
                  animation.currentTime = 1000;
                }
            });
            await shoot(page, `work-running-${name}`);
            const conversation = page.getByRole("region", {
              name: "Conversation",
            });

            // One line for the turn, shimmering: what the Bot said last, or what its step is doing.
            const summary = conversation
              .locator('[data-slot="worked-for"][data-running] summary')
              .first();
            const line = summary.locator(".tool-line-running").first();
            await expectSettled(() => line.isVisible()).toBe(true);
            expect(
              await line.evaluate(
                (element) => getComputedStyle(element).animationName,
              ),
            ).toBe("tool-line-shimmer");
            // Nothing is drawn under it: the line says it, and opened, it lists it.
            await expectSettled(() =>
              conversation.getByRole("list", { name: "Working now" }).count(),
            ).toBe(0);
            // Opened, the command running now is one of its rows, named by what runs, shimmering.
            await summary.click();
            const work = conversation
              .locator('[data-slot="worked-for"]')
              .first();
            await expectSettled(() =>
              work
                .getByText("python3 save_csv.py top-articles.csv", {
                  exact: false,
                })
                .first()
                .isVisible(),
            ).toBe(true);
            await expectSettled(() =>
              work
                .locator(".tool-line-running", { hasText: "Running a command" })
                .first()
                .isVisible(),
            ).toBe(true);
            // What the commands printed stays behind the fold in the conversation.
            expect(
              (
                await foldOf(
                  page,
                  'section[aria-label="Conversation"] section[aria-label="Ran a command"]',
                )
              ).filter((fold) => fold !== "folded"),
            ).toEqual([]);
            await expectSettled(() =>
              conversation.getByText("debug: fetched page 20").isVisible(),
            ).toBe(false);
            // Beside it, the side rail shows what the first command printed.
            await expectSettled(() =>
              page
                .getByRole("complementary", { name: "Computer activity" })
                .getByText("debug: fetched page 20")
                .isVisible(),
            ).toBe(true);
          } finally {
            await page.close();
          }
        }, 90_000);
      }
});
