import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";

/**
 * A Bot's step lines sit in the conversation as their neighbours do, running or done.
 *
 * Two things were reported in the web app, on a Bot that says a line on the way between its steps:
 *
 * - While a step ran, it sat about 80 pixels under the line the Bot had just said, three times the
 *   gap between any other two rows. The line was the last words of the reply so far, so the room for
 *   the reply's Copy toolbar was kept under it, unseen, while the turn ran. A step drawn after it
 *   landed under that empty room. The room is for a reply still being written at the end of the
 *   conversation; a line with a step after it is not one.
 * - A single "Read web pages" line had no icon, while the folded line of steps above it had one.
 *   A lone call the server ran was drawn without the icon its kind of step has everywhere else.
 *
 * Both are gone with the shape they were found in: a conversation turn is now one line from the
 * moment it is sent (`TurnLine`), what the Bot said on the way and every step inside it, and its
 * rows keep one grid. The real transcript is drawn in a real browser, bundled from the fixture
 * beside this file, with the app's stylesheet: running and answered, the turn is one line with the
 * words on the way behind it, and opened, a step that doesn't open lines up with those that do.
 * Light and dark, a phone's width and a laptop's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/step-rows-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as step-rows-<state>-<engine>-<theme>-<width>.png.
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
  { width: 400, height: 860 },
  { width: 1440, height: 900 },
];
type Theme = (typeof THEMES)[number];
type State = "running" | "done" | "tool-then-app";

const COMPLETED = "Worked through 3 steps";
/** The turn that looked for a tool, then listed events on Google Calendar. */
const ON_ONE_APP = "worked through 2 steps";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "step-rows-layout.fixture.tsx")],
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
});

async function open(
  engine: string,
  theme: Theme,
  window: { width: number; height: number },
  state: State,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/steps.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/steps.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?state=${state}`);
  // The turn's one line (`TurnLine`): running, it says what it is doing; done, what it did.
  if (state === "running")
    await page.locator('[data-slot="worked-for"]').waitFor();
  else
    await page
      .getByText(state === "done" ? COMPLETED : ON_ONE_APP, { exact: true })
      .waitFor();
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

/** What the Bot said on the way, between its steps. */
function onTheWay(page: Page) {
  return page.getByText("I'll read the IMF's press release", { exact: false });
}

describe.skipIf(!asked)("a Bot's step lines among its words", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const where = `in ${engine}, ${theme}, ${window.width}px`;

        test(`the turn is one line while the page is read and once answered, with the Bot's words on the way inside it, ${where}`, async () => {
          const running = await open(engine, theme, window, "running");
          const done = await open(engine, theme, window, "done");
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              for (const [state, page] of [
                ["running", running],
                ["done", done],
              ] as const)
                await page.screenshot({
                  path: join(
                    shots,
                    `step-rows-${state}-${engine}-${theme}-${window.width}.png`,
                  ),
                });
            }
            for (const page of [running, done]) {
              // One line for the turn, and what the Bot said on the way is behind it, not beside it.
              expect(
                await page.locator('[data-slot="worked-for"]').count(),
              ).toBe(1);
              expect(await onTheWay(page).isVisible()).toBe(false);
            }
            expect(await running.getByText(/…$/).first().isVisible()).toBe(
              true,
            );
            const summary = done
              .locator('[data-slot="worked-for"] summary')
              .filter({ hasText: COMPLETED });
            expect(await summary.count()).toBe(1);
            // The answer is in view; opened, the line shows the words on the way and the page read.
            expect(
              await done
                .getByText("weaker trade", { exact: false })
                .isVisible(),
            ).toBe(true);
            await summary.click();
            await style(done);
            await onTheWay(done).waitFor();
            expect(await onTheWay(done).isVisible()).toBe(true);
            // Inside the line, not a row of the conversation of its own.
            expect(
              await onTheWay(done).evaluate(
                (words) => words.closest('[data-slot="worked-for"]') !== null,
              ),
            ).toBe(true);
          } finally {
            await running.close();
            await done.close();
          }
        }, 60_000);

        test(`a step that doesn't open draws its mark where the chevrons of the rows that open are, and its words start where theirs do, ${where}`, async () => {
          const page = await open(engine, theme, window, "tool-then-app");
          try {
            await page
              .locator('[data-slot="worked-for"] summary')
              .filter({ hasText: ON_ONE_APP })
              .click();
            await page.getByText("List events", { exact: true }).waitFor();
            await style(page);
            await still(page);
            const placed = await page.evaluate(() => {
              const rows = [
                ...document.querySelectorAll(
                  '[data-slot="worked-for"] ol[aria-label="Tool steps"] > li',
                ),
              ];
              const row = (words: string) => {
                const li = rows.find((one) => one.textContent?.includes(words));
                const label = [...(li?.querySelectorAll("span") ?? [])].find(
                  (span) =>
                    span.childElementCount === 0 && span.textContent === words,
                );
                return { li, label };
              };
              const looked = row("Looked for a tool");
              const listed = row("List events");
              const mark = looked.li?.querySelector("svg");
              const chevron = listed.li?.querySelector(".tool-line-chevron");
              if (!mark || !chevron || !looked.label || !listed.label)
                throw new Error("no wrench, chevron or words");
              const centre = (element: Element) => {
                const box = element.getBoundingClientRect();
                return box.left + box.width / 2;
              };
              return {
                markOffChevron: Math.abs(centre(mark) - centre(chevron)),
                wordsApart: Math.abs(
                  looked.label.getBoundingClientRect().left -
                    listed.label.getBoundingClientRect().left,
                ),
              };
            });
            expect(placed.markOffChevron).toBeLessThan(1);
            expect(placed.wordsApart).toBeLessThan(1);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
});
