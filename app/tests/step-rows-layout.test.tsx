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
 * The real transcript is drawn in a real browser, bundled from the fixture beside this file, with
 * the app's stylesheet: the gap above the page still being read is the gap above it once read, and
 * the single line's icon is drawn as the folded line's is, lined up with it. Light and dark, a
 * phone's width and a laptop's.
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
/** The page read on its own. */
const SINGLE = "Read web pages";
/** The turn that looked for a tool, then listed events on Google Calendar. */
const ON_ONE_APP = "worked through 2 steps";

function singleLine(page: Page) {
  return page
    .locator("[data-transcript-column] span:not(li span)", {
      hasText: new RegExp(`^${SINGLE}$`),
    })
    .first();
}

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
  if (state === "running") {
    // The single line itself, beside the Bot's narration.
    await singleLine(page).waitFor();
  } else {
    await page
      .getByText(state === "done" ? COMPLETED : ON_ONE_APP, { exact: true })
      .waitFor();
  }
  // While the turn runs, the Bot's words on the way are in its open line; once it is done, folded in it.
  if (state === "running")
    await page
      .getByText("press release", { exact: false })
      .first()
      .waitFor({ timeout: 15_000 });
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

/** From the foot of the Bot's line on the way to the top of the single page's line. */
function gapAboveSingle(page: Page) {
  return page.evaluate((label) => {
    const said = [...document.querySelectorAll("[data-reply-prose]")].find(
      (prose) => (prose.textContent ?? "").startsWith("The October outlook"),
    );
    const lastWords = [...(said?.querySelectorAll("p") ?? [])].at(-1);
    const words = [...document.querySelectorAll("span")].find(
      (span) =>
        span.childElementCount === 0 &&
        span.textContent === label &&
        span.closest("li") === null,
    );
    if (!lastWords || !words) throw new Error("no line on the way, or no step");
    return Math.round(
      words.getBoundingClientRect().top -
        lastWords.getBoundingClientRect().bottom,
    );
  }, SINGLE);
}

/**
 * The single line beside the turn's list of steps: where its words start against the list's, and its
 * icon, which is bare and 16px as the rows' marks are.
 */
function singleAgainstList(page: Page) {
  return page.evaluate((label) => {
    const leaf = (root: Element | null, words?: string) =>
      [...(root?.querySelectorAll("span") ?? [])].find(
        (span) =>
          span.childElementCount === 0 &&
          (words === undefined
            ? Boolean(span.textContent)
            : span.textContent === words) &&
          !span.closest("[aria-hidden]"),
      );
    const line = document.querySelector('[data-slot="turn-line"]');
    const single = [...(line?.querySelectorAll("span") ?? [])].find(
      (span) =>
        span.childElementCount === 0 &&
        span.textContent === label &&
        span.closest("li") === null,
    );
    const row = line?.querySelector('ol[aria-label="Tool steps"] > li');
    const rowWords = row?.querySelector("summary > span:last-child")
      ? leaf(row.querySelector("summary > span:last-child"))
      : leaf(row ?? null);
    if (!single || !rowWords) throw new Error("no single line, or no row");
    const icon = single.parentElement?.querySelector("svg");
    return {
      wordsApart: Math.abs(
        single.getBoundingClientRect().left -
          rowWords.getBoundingClientRect().left,
      ),
      iconWidth: icon ? Math.round(icon.getBoundingClientRect().width) : null,
      circled:
        single
          .closest("[data-slot='tool-line'], details")
          ?.querySelector(".rounded-full") != null,
    };
  }, SINGLE);
}

describe.skipIf(!asked)("a Bot's step lines among its words", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const where = `in ${engine}, ${theme}, ${window.width}px`;

        test(`the current step sits below the Bot's words in the turn's line, which folds when the answer is ready, ${where}`, async () => {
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
            const whileRunning = await gapAboveSingle(running);
            expect(whileRunning).toBeGreaterThan(0);
            expect(whileRunning).toBeLessThanOrEqual(40);
            // Done: the turn's line, folded over its steps and what the Bot said on the way.
            const summary = done
              .locator('[data-slot="turn-line"] > summary')
              .filter({
                hasText: COMPLETED,
              });
            expect(await summary.count()).toBe(1);
            expect(await singleLine(done).isVisible()).toBe(false);
            await summary.click();
            expect(await singleLine(done).isVisible()).toBe(true);
            expect(
              await done
                .getByText("press release", { exact: false })
                .first()
                .isVisible(),
            ).toBe(true);
          } finally {
            await running.close();
            await done.close();
          }
        }, 60_000);

        test(`a single "${SINGLE}" line is one more row of the turn's list, running and reopened, ${where}`, async () => {
          const running = await open(engine, theme, window, "running");
          const done = await open(engine, theme, window, "done");
          try {
            // Its words start where the list's do; its icon is bare and 16px, as the rows' marks are.
            const live = await singleAgainstList(running);
            expect(live.wordsApart).toBeLessThan(1);
            expect(live.iconWidth).toBe(16);
            expect(live.circled).toBe(false);
            // The same once the turn is done and opened again.
            await done
              .locator('[data-slot="turn-line"] > summary')
              .filter({
                hasText: COMPLETED,
              })
              .click();
            // A finished turn's rows are drawn once it is opened, so styled once they are.
            await style(done);
            expect(await singleAgainstList(done)).toEqual(live);
          } finally {
            await running.close();
            await done.close();
          }
        }, 60_000);

        test(`a step that doesn't open keeps the chevron's room: its mark stands where the rows' marks do, and its words start where theirs do, ${where}`, async () => {
          const page = await open(engine, theme, window, "tool-then-app");
          try {
            await page
              .locator('[data-slot="turn-line"] > summary')
              .filter({ hasText: ON_ONE_APP })
              .click();
            await page.getByText("List events", { exact: true }).waitFor();
            await style(page);
            await still(page);
            const placed = await page.evaluate(() => {
              const rows = [
                ...document.querySelectorAll(
                  '[data-slot="turn-line"] ol[aria-label="Tool steps"] > li',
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
              const mark = looked.label?.previousElementSibling;
              const logo = listed.label?.previousElementSibling;
              if (!mark || !logo || !looked.label || !listed.label)
                throw new Error("no wrench, logo or words");
              const centre = (element: Element) => {
                const box = element.getBoundingClientRect();
                return box.left + box.width / 2;
              };
              return {
                markOffLogo: Math.abs(centre(mark) - centre(logo)),
                wordsApart: Math.abs(
                  looked.label.getBoundingClientRect().left -
                    listed.label.getBoundingClientRect().left,
                ),
              };
            });
            expect(placed.markOffLogo).toBeLessThan(1);
            expect(placed.wordsApart).toBeLessThan(1);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
});
