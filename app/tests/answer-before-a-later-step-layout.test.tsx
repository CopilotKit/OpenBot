import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { ANSWER_LEAD, CORRECTION } from "./answer-before-a-later-step.replay";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A turn that answers, takes one more step and ends on a correction, in a real browser: the answer
 * is on screen without opening anything, above the correction.
 *
 * Found in the parity runs (EA PX-01, 12 Dec 2026): the conversation took the correction for the
 * answer and folded the answer into "Worked through 12 steps". Now every word the Bot wrote is drawn
 * as a reply is, in order, and each run of steps between them is one closed line: none of the words
 * sits inside a line, every line is closed and laid out as a step line is, and nothing runs off the
 * side. Light and dark, a phone's width and a laptop's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/answer-before-a-later-step-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as answer-before-a-later-step-<engine>-<theme>-<width>.png.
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
  { width: 1280, height: 900 },
];
type Theme = (typeof THEMES)[number];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "answer-before-a-later-step-layout.fixture.tsx"),
    ],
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
  /** `task`: the same turn in a task's thread (the fixture's `?task`). */
  thread: "conversation" | "task" = "conversation",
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
    if (path === "/answer.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/answer.js"></script></body></html>`,
    });
  });
  await page.goto(thread === "task" ? `${ORIGIN}/?task` : ORIGIN);
  await page
    .locator('[data-slot="worked-for"] summary')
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

describe.skipIf(!asked)(
  "a turn that answers, takes a step and corrects itself",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of WINDOWS)
          for (const thread of ["conversation", "task"] as const) {
            const where = `in a ${thread} thread, ${engine}, ${theme}, ${window.width}px`;

            test(`the answer and the correction are on the page in order, each run of steps one closed line, ${where}`, async () => {
              const page = await open(engine, theme, window, thread);
              try {
                if (shots) {
                  mkdirSync(shots, { recursive: true });
                  await page.screenshot({
                    path: join(
                      shots,
                      `answer-before-a-later-step-${thread}-${engine}-${theme}-${window.width}.png`,
                    ),
                    fullPage: true,
                  });
                }
                const placed = await page.evaluate(
                  ([words]) => {
                    const column = document.querySelector(
                      "[data-transcript-column]",
                    );
                    if (!column) throw new Error("no transcript column");
                    const columnBox = column.getBoundingClientRect();
                    const said = words.map((text) => {
                      const element = [
                        ...column.querySelectorAll<HTMLElement>("p, strong"),
                      ].find((one) => one.textContent?.includes(text));
                      if (!element) throw new Error(`no "${text}"`);
                      const box = element.getBoundingClientRect();
                      return {
                        top: box.top,
                        height: box.height,
                        // Behind a closed fold, a box is drawn with no size.
                        folded: element.closest("details:not([open])") !== null,
                        inLine:
                          element.closest('[data-slot="worked-for"]') !== null,
                        inside:
                          box.left >= columnBox.left - 0.5 &&
                          box.right <= columnBox.right + 0.5,
                        colour: getComputedStyle(element).color,
                      };
                    });
                    const lines = [
                      ...column.querySelectorAll<HTMLDetailsElement>(
                        '[data-slot="worked-for"] details',
                      ),
                      // A turn's own lines, not a step's fold inside one.
                    ].filter((line) => !line.parentElement?.closest("details"));
                    const summaries = lines.map((line) => {
                      const summary = line.querySelector("summary");
                      const box = summary?.getBoundingClientRect();
                      return {
                        open: line.open,
                        text: summary?.textContent ?? "",
                        top: box?.top ?? -1,
                        height: box?.height ?? 0,
                        inside: box
                          ? box.left >= columnBox.left - 0.5 &&
                            box.right <= columnBox.right + 0.5
                          : false,
                      };
                    });
                    const scroller = column.closest(
                      '[data-slot="message-scroller-viewport"]',
                    );
                    // The reply's actions (Copy), and the bottom of everything else the turn draws.
                    const actions = [
                      ...column.querySelectorAll<HTMLElement>(
                        "[data-reply-actions]",
                      ),
                    ].map((element) => {
                      const box = element.getBoundingClientRect();
                      return {
                        top: box.top,
                        height: box.height,
                        left: box.left,
                      };
                    });
                    const rowsAbove = [
                      ...column.querySelectorAll<HTMLElement>(
                        '[data-slot="message-scroller-item"]',
                      ),
                    ].map((row) => {
                      const actionsIn = row.querySelector(
                        "[data-reply-actions]",
                      );
                      const box = (
                        actionsIn?.previousElementSibling ?? row
                      ).getBoundingClientRect();
                      return box.bottom;
                    });
                    return {
                      said,
                      summaries,
                      actions,
                      lowestRow: Math.max(...rowsAbove),
                      columnLeft: columnBox.left,
                      sideways: scroller
                        ? scroller.scrollWidth - scroller.clientWidth
                        : document.documentElement.scrollWidth - innerWidth,
                    };
                  },
                  [[ANSWER_LEAD, CORRECTION.slice(0, 40)]] as const,
                );
                for (const words of placed.said) {
                  expect(words.folded).toBe(false);
                  expect(words.inLine).toBe(false);
                  expect(words.height).toBeGreaterThan(0);
                  expect(words.inside).toBe(true);
                }
                // In the order the Bot wrote them.
                const [answer, correction] = placed.said;
                expect(answer?.top).toBeLessThan(correction?.top ?? 0);
                // The answer reads as a reply does, not in the steps' quieter colour.
                expect(answer?.colour).toBe(correction?.colour);
                // Two runs of steps, each one closed line, a line's height, in the column.
                expect(placed.summaries).toHaveLength(2);
                for (const line of placed.summaries) {
                  expect(line.open).toBe(false);
                  expect(line.text).not.toContain(ANSWER_LEAD);
                  expect(line.height).toBeGreaterThan(12);
                  expect(line.height).toBeLessThan(48);
                  expect(line.inside).toBe(true);
                }
                // Each line sits where its steps ran: the searches above the answer, the read between
                // the answer and the correction.
                const [searches, read] = placed.summaries;
                expect(searches?.top).toBeLessThan(answer?.top ?? 0);
                expect(read?.top).toBeGreaterThan(answer?.top ?? 0);
                expect(read?.top).toBeLessThan(correction?.top ?? 0);
                // The reply's actions come last, once: under the correction, at the column's start.
                expect(placed.actions).toHaveLength(1);
                const [actions] = placed.actions;
                expect(actions?.height).toBeGreaterThan(0);
                expect(actions?.top).toBeGreaterThan(correction?.top ?? 0);
                expect(actions?.top).toBeGreaterThanOrEqual(placed.lowestRow);
                expect(
                  Math.abs((actions?.left ?? 0) - placed.columnLeft),
                ).toBeLessThan(24);
                expect(placed.sideways).toBeLessThanOrEqual(0);
              } finally {
                await page.close();
              }
            }, 60_000);
          }
  },
);
