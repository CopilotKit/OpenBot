import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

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

/** The folded line of the search and the page read beside it, before the Bot's words. */
const RESEARCHED = "Worked through 2 steps";
/**
 * The line of the page read on its own, after the Bot's words, once it was read. What a Bot writes
 * is never folded away: only its steps fold, each run of them between its words a line of its own,
 * where it ran (`foldTurnWork`, tasks/turn-work.ts).
 */
const COMPLETED = "Worked through 1 step";
/** The page read on its own. */
const SINGLE = "Read web pages";
/**
 * The turn that looked for a tool, then listed events on Google Calendar. Said after the app's
 * name, so in lower case: "Google Calendar  worked through 2 steps".
 */
const ON_ONE_APP = "worked through 2 steps";

async function bundle(): Promise<string> {
  const built = await browserBuild({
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
}, BROWSER_TEARDOWN_MS);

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
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/steps.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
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
    // The page still being read, as the turn's newest line, running.
    await page
      .locator('[data-slot="worked-for"] summary', { hasText: SINGLE })
      .waitFor({ timeout: 15_000 });
  } else {
    await page
      .getByText(state === "done" ? COMPLETED : ON_ONE_APP, { exact: true })
      .waitFor();
  }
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

/**
 * A step line by its words: where its words start, and the icon drawn before them. A line of its
 * own by default; `inList`, a row of the same name inside what a folded line opens to.
 */
function line(page: Page, label: string, inList = false) {
  return page.evaluate(
    ([label, inList]) => {
      const words = [...document.querySelectorAll("span")].find(
        (span) =>
          span.childElementCount === 0 &&
          span.textContent === label &&
          (span.closest("li") !== null) === inList,
      );
      if (!words) throw new Error(`no line reading "${label}"`);
      const box = words.getBoundingClientRect();
      // The line's own text: its icon, if it has one, and its words.
      const icon = words.parentElement?.querySelector("svg") ?? null;
      const tile = icon?.parentElement ?? null;
      const rounded = (rect: DOMRect) => [
        Math.round(rect.width),
        Math.round(rect.height),
      ];
      const look = (element: Element | null) => {
        if (!element) return null;
        const style = getComputedStyle(element);
        return {
          size: rounded(element.getBoundingClientRect()),
          colour: style.color,
          background: style.backgroundColor,
          radius: style.borderRadius,
        };
      };
      return {
        // Where the line's first icon starts: a folded line of two kinds has two, so its words start later.
        iconLeft: tile ? Math.round(tile.getBoundingClientRect().left) : null,
        top: box.top,
        icon: look(icon),
        tile: look(tile),
        // The icon's centre against the words' centre: lined up on the line.
        iconOffCentre: icon
          ? Math.round(
              icon.getBoundingClientRect().top +
                icon.getBoundingClientRect().height / 2 -
                (box.top + box.height / 2),
            )
          : null,
        // From the last of the line's icons (a folded line overlaps one per kind) to its words.
        wordsFromIcon:
          icon && words.previousElementSibling
            ? Math.round(
                box.left -
                  words.previousElementSibling.getBoundingClientRect().right,
              )
            : null,
      };
    },
    [label, inList] as const,
  );
}

describe.skipIf(!asked)("a Bot's step lines among its words", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const where = `in ${engine}, ${theme}, ${window.width}px`;

        test(`while it works and once done, the Bot's words stay in view between its step lines, the newest running, ${where}`, async () => {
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
            // Running: the research done before the Bot's words is a line of its own, finished; the
            // words stand in view under it; and the page still being read is the newest line, the one
            // that runs, on one row with its chevron and icon.
            const lines = (page: Page) =>
              page.locator('[data-slot="worked-for"] summary');
            await expectSettled(() =>
              lines(running).filter({ hasText: RESEARCHED }).count(),
            ).toBe(1);
            await expectSettled(() =>
              running.locator('[data-message-id="on-the-way"]').isVisible(),
            ).toBe(true);
            const placed = await running.evaluate(() => {
              const summaries = [
                ...document.querySelectorAll(
                  '[data-slot="worked-for"] summary',
                ),
              ];
              const live = summaries.filter(
                (summary) =>
                  summary.querySelector(".tool-line-running") !== null,
              );
              const newest = summaries.at(-1);
              const chevron = newest?.querySelector(".tool-line-chevron");
              const centre = (element: Element) => {
                const box = element.getBoundingClientRect();
                return box.top + box.height / 2;
              };
              return {
                running: live.length,
                newestRuns: newest !== undefined && live.includes(newest),
                newestHeight: newest?.getBoundingClientRect().height ?? 99,
                chevronOffLine:
                  newest && chevron
                    ? Math.abs(centre(chevron) - centre(newest))
                    : 99,
              };
            });
            expect(placed.running).toBe(1);
            expect(placed.newestRuns).toBe(true);
            expect(placed.newestHeight).toBeLessThanOrEqual(28);
            expect(placed.chevronOffLine).toBeLessThan(1.5);

            // Done: the same two lines, neither running, the Bot's words between them and its
            // answer under the last; the last opens to the page read on its own.
            await expectSettled(() =>
              lines(done).filter({ hasText: RESEARCHED }).count(),
            ).toBe(1);
            const summary = lines(done).filter({ hasText: COMPLETED });
            await expectSettled(() => summary.count()).toBe(1);
            await expectSettled(() =>
              done.locator(".tool-line-running").count(),
            ).toBe(0);
            await expectSettled(() =>
              done.locator('[data-message-id="on-the-way"]').isVisible(),
            ).toBe(true);
            await expectSettled(() =>
              done.locator('[data-message-id="answer"]').isVisible(),
            ).toBe(true);
            await summary.click();
            await expectSettled(() =>
              done
                .locator(
                  '[data-slot="worked-for"] ol[aria-label="Tool steps"] li',
                  { hasText: SINGLE },
                )
                // The folded search's list reads a page too; the single one is the turn's last.
                .last()
                .isVisible(),
            ).toBe(true);
          } finally {
            await running.close();
            await done.close();
          }
        }, 60_000);

        test(`opened, a page read on its own is a row whose icon is bare, as every step's is, ${where}`, async () => {
          const done = await open(engine, theme, window, "done");
          try {
            await done
              .locator('[data-slot="worked-for"] summary')
              .filter({
                hasText: COMPLETED,
              })
              .click();
            // A finished turn's rows are drawn once it is opened, so styled once they are.
            await style(done);
            const row = await line(done, SINGLE, true);
            expect(row.icon?.size).toEqual([16, 16]);
            expect(row.tile?.background).toBe("rgba(0, 0, 0, 0)");
          } finally {
            await done.close();
          }
        }, 60_000);

        test(`a step on no app is one more row of the list: its mark where the logos are, its words where theirs start, ${where}`, async () => {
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
              const wrench = looked.li?.querySelector("svg");
              const logo = listed.li?.querySelector('[role="img"]');
              if (!wrench || !logo || !looked.label || !listed.label)
                throw new Error("no wrench, logo or words");
              const centre = (element: Element) => {
                const box = element.getBoundingClientRect();
                return box.left + box.width / 2;
              };
              // No tile behind the wrench: bare, as the logo beside it is.
              const tiled = [
                wrench.parentElement,
                wrench.parentElement?.parentElement,
              ]
                .filter((element): element is HTMLElement => Boolean(element))
                .some(
                  (element) =>
                    getComputedStyle(element).backgroundColor !==
                    "rgba(0, 0, 0, 0)",
                );
              const lookedBox = looked.li?.getBoundingClientRect();
              const listedBox = listed.li?.getBoundingClientRect();
              return {
                markApart: Math.abs(centre(wrench) - centre(logo)),
                wordsApart: Math.abs(
                  looked.label.getBoundingClientRect().left -
                    listed.label.getBoundingClientRect().left,
                ),
                tiled,
                heights: [lookedBox?.height, listedBox?.height],
                // The rows sit one under the other, a row's gap apart (`space-y-2`), no wider.
                gap:
                  lookedBox && listedBox
                    ? listedBox.top - lookedBox.bottom
                    : -1,
              };
            });
            expect(placed.markApart).toBeLessThan(1);
            expect(placed.wordsApart).toBeLessThan(1);
            expect(placed.tiled).toBe(false);
            expect(placed.heights[0]).toBe(placed.heights[1]);
            expect(placed.gap).toBeGreaterThanOrEqual(0);
            expect(placed.gap).toBeLessThanOrEqual(8);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
});
