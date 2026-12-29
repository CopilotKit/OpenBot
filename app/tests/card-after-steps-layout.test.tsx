import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  ANSWER_LEAD,
  CARD_LINK,
  CARD_TITLE,
  FIRST_QUESTION_GUIDE,
  FOLLOWED_GUIDE,
  FOLLOWED_GUIDE_LINK,
  LOOKED_UP_BOT,
  LOOKED_UP_PASSAGE,
  LOOKUPS_ANSWER_LEAD,
  REPLACED_GUIDE,
  REPLACING_GUIDE,
  ROUTINE_ANSWER_LEAD,
  SECOND_QUESTION_GUIDE,
  SHOWN_GUIDE,
  SHOWN_GUIDE_LINK,
} from "./card-after-steps.replay";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A finished turn with a card the Bot drew for the person among its steps, in a real browser: the
 * card is on screen without opening anything, and only the steps fold.
 *
 * Found in dogfooding: asked "how do I import from ChatGPT?", General Assistant drew the guide card
 * with the steps and "Open Import" and answered "The steps … are on the card", and once the turn
 * ended the card sat inside the closed "OpenBot settings worked through 1 step" line. Now the card
 * stands where it was drawn, whole and in the column, between the closed line of the step taken
 * before it and the words after it, and the reply's Copy comes once, last. Light and dark, a
 * phone's width and a laptop's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/card-after-steps-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as card-after-steps-<engine>-<theme>-<width>.png.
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
    entrypoints: [join(import.meta.dir, "card-after-steps-layout.fixture.tsx")],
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
  turn = "",
  /** What is on the page once the turn is drawn: its line of steps, where it has one. */
  drawn = '[data-slot="worked-for"] summary',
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
    if (path === "/card.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/card.js"></script></body></html>`,
    });
  });
  await page.goto(turn ? `${ORIGIN}/?turn=${turn}` : ORIGIN);
  await page.locator(drawn).first().waitFor({ timeout: 15_000 });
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

describe.skipIf(!asked)("a card drawn among a finished turn's steps", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const where = `in ${engine}, ${theme}, ${window.width}px`;

        test(`the card stands in view between its closed line of steps and the answer, ${where}`, async () => {
          const page = await open(engine, theme, window);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `card-after-steps-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
            }
            const placed = await page.evaluate(
              ([title, link, answer]) => {
                const column = document.querySelector(
                  "[data-transcript-column]",
                );
                if (!column) throw new Error("no transcript column");
                const columnBox = column.getBoundingClientRect();
                const where = (element: Element) => {
                  const box = element.getBoundingClientRect();
                  return {
                    top: box.top,
                    bottom: box.bottom,
                    height: box.height,
                    // Behind a closed fold, a box is drawn with no size.
                    folded: element.closest("details:not([open])") !== null,
                    inLine:
                      element.closest('[data-slot="worked-for"]') !== null,
                    inside:
                      box.left >= columnBox.left - 0.5 &&
                      box.right <= columnBox.right + 0.5,
                  };
                };
                const find = (selector: string, text: string) => {
                  const element = [
                    ...column.querySelectorAll<HTMLElement>(selector),
                  ].find((one) => one.textContent?.trim().startsWith(text));
                  if (!element) throw new Error(`no "${text}"`);
                  return where(element);
                };
                const lines = [
                  ...column.querySelectorAll<HTMLDetailsElement>(
                    '[data-slot="worked-for"] details',
                  ),
                  // A turn's own lines, not a step's fold inside one.
                ].filter((line) => !line.parentElement?.closest("details"));
                const summaries = lines.map((line) => {
                  const summary = line.querySelector("summary");
                  return {
                    open: line.open,
                    ...(summary
                      ? where(summary)
                      : {
                          top: -1,
                          bottom: -1,
                          height: 0,
                          folded: true,
                          inLine: true,
                          inside: false,
                        }),
                  };
                });
                const actions = [
                  ...column.querySelectorAll<HTMLElement>(
                    "[data-reply-actions]",
                  ),
                ].map((element) => where(element));
                const scroller = column.closest(
                  '[data-slot="message-scroller-viewport"]',
                );
                return {
                  title: find("p, span, div, h3, h4", title),
                  link: find("a", link),
                  answer: find("p, li", answer),
                  summaries,
                  actions,
                  sideways: scroller
                    ? scroller.scrollWidth - scroller.clientWidth
                    : document.documentElement.scrollWidth - innerWidth,
                };
              },
              [CARD_TITLE, CARD_LINK, ANSWER_LEAD] as const,
            );
            // The card, its link and the answer are on the page as they are, none behind a line.
            for (const shown of [placed.title, placed.link, placed.answer]) {
              expect(shown.folded).toBe(false);
              expect(shown.inLine).toBe(false);
              expect(shown.height).toBeGreaterThan(0);
              expect(shown.inside).toBe(true);
            }
            // The step it took first is still one closed line, a line's height, above the card.
            expect(placed.summaries).toHaveLength(1);
            const [line] = placed.summaries;
            expect(line?.open).toBe(false);
            expect(line?.height).toBeGreaterThan(12);
            expect(line?.height).toBeLessThan(48);
            expect(line?.inside).toBe(true);
            expect(line?.bottom).toBeLessThanOrEqual(placed.title.top);
            // In the order they came: the line, the card, then the answer under it.
            expect(placed.title.top).toBeLessThan(placed.link.top);
            expect(placed.link.bottom).toBeLessThanOrEqual(placed.answer.top);
            // The reply's actions come once, last.
            expect(placed.actions).toHaveLength(1);
            const [actions] = placed.actions;
            expect(actions?.height).toBeGreaterThan(0);
            expect(actions?.top).toBeGreaterThanOrEqual(placed.answer.bottom);
            expect(placed.sideways).toBeLessThanOrEqual(0);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
});

/**
 * A finished turn whose Bot read OpenBot's guide for itself and then made the routine
 * (`ROUTINE_TURN`), from the reporter's screenshot: the guide folds into the turn's one closed line
 * with the Routines steps, and opens from it; only the answer stands in view. Found in dogfooding
 * (14 Dec 2026, P2): "Here's how to do it yourself" stood above "Routines worked through 2 steps",
 * for a job the Bot had just done.
 */
describe.skipIf(!asked)(
  "a guide a Bot read before doing the job itself",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of WINDOWS) {
          const where = `in ${engine}, ${theme}, ${window.width}px`;

          test(`the guide folds with the steps and the answer stands in view, ${where}`, async () => {
            const page = await open(engine, theme, window, "routine");
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `guide-followed-${engine}-${theme}-${window.width}.png`,
                  ),
                  fullPage: true,
                });
              }
              const read = () =>
                page.evaluate(
                  ([guide, link, answer]) => {
                    const column = document.querySelector(
                      "[data-transcript-column]",
                    );
                    if (!column) throw new Error("no transcript column");
                    const columnBox = column.getBoundingClientRect();
                    const shown = (element: Element) => {
                      const box = element.getBoundingClientRect();
                      return (
                        element.closest("details:not([open])") === null &&
                        box.height > 0 &&
                        box.left >= columnBox.left - 0.5 &&
                        box.right <= columnBox.right + 0.5
                      );
                    };
                    const inLine = (element: Element) =>
                      element.closest('[data-slot="worked-for"]') !== null;
                    const all = (selector: string, text: string) =>
                      [
                        ...column.querySelectorAll<HTMLElement>(selector),
                      ].filter((one) =>
                        one.textContent?.trim().startsWith(text),
                      );
                    const lines = [
                      ...column.querySelectorAll<HTMLDetailsElement>(
                        '[data-slot="worked-for"] details',
                      ),
                    ].filter((line) => !line.parentElement?.closest("details"));
                    return {
                      lines: lines.map((line) => line.open),
                      guide: all("p, span, div, h3, h4", guide).map((one) => ({
                        shown: shown(one),
                        inLine: inLine(one),
                      })),
                      link: all("a", link).map((one) => ({
                        shown: shown(one),
                        inLine: inLine(one),
                      })),
                      answer: all("p, li", answer).some(
                        (one) => shown(one) && !inLine(one),
                      ),
                      sideways:
                        (column.closest(
                          '[data-slot="message-scroller-viewport"]',
                        )?.scrollWidth ?? 0) -
                        (column.closest(
                          '[data-slot="message-scroller-viewport"]',
                        )?.clientWidth ?? 0),
                    };
                  },
                  [
                    FOLLOWED_GUIDE,
                    FOLLOWED_GUIDE_LINK,
                    ROUTINE_ANSWER_LEAD,
                  ] as const,
                );
              const placed = await read();
              // The answer is in view; nothing of the guide is, neither its steps' title nor its link.
              expect(placed.answer).toBe(true);
              for (const one of [...placed.guide, ...placed.link])
                expect(one.shown).toBe(false);
              // One closed line holds the guide with the Routines steps.
              expect(placed.lines).toEqual([false]);
              expect(placed.sideways).toBeLessThanOrEqual(0);

              // Opened, the line holds the guide's card, where the person can still read it.
              await page
                .locator('[data-slot="worked-for"] summary')
                .first()
                .click();
              await page.waitForFunction(
                (guide) =>
                  [
                    ...document.querySelectorAll('[data-slot="worked-for"] *'),
                  ].some(
                    (one) =>
                      one.textContent?.trim().startsWith(guide) &&
                      one.getBoundingClientRect().height > 0,
                  ),
                FOLLOWED_GUIDE,
              );
              // The opened line draws classes the closed page didn't have: style them too.
              await style(page);
              await still(page);
              const opened = await read();
              expect(opened.guide.some((one) => one.shown && one.inLine)).toBe(
                true,
              );
              if (shots)
                await page.screenshot({
                  path: join(
                    shots,
                    `guide-followed-opened-${engine}-${theme}-${window.width}.png`,
                  ),
                  fullPage: true,
                });
            } finally {
              await page.close();
            }
          }, 60_000);
        }
  },
);

/**
 * Two guides in one finished turn. The Bot asked again (`REPLACED_TURN`): the one it replaced folds into
 * the turn's one closed line and opens from it, and one card stands in view. The person asked two
 * things (`TWO_QUESTIONS_TURN`): both stand in view. Found in dogfooding (28 Dec 2026): "where are my
 * connected apps?" was answered with two full cards, the wrong job's first.
 */
describe.skipIf(!asked)("two guides in one finished turn", () => {
  // Drawn once a card's link is: a turn with nothing to fold has no line of steps to wait for.
  const LINK = "[data-transcript-column] a";
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const where = `in ${engine}, ${theme}, ${window.width}px`;
        /** Each title's card on screen: outside the turn's line, or inside it once opened. */
        const cards = (page: Page, titles: readonly string[]) =>
          page.evaluate((titles) => {
            const column = document.querySelector("[data-transcript-column]");
            if (!column) throw new Error("no transcript column");
            const edge = column.getBoundingClientRect();
            return titles.map((title) => {
              const drawn = [
                ...column.querySelectorAll("p, span, div, h3, h4"),
              ].filter((one) => {
                const box = one.getBoundingClientRect();
                return (
                  one.textContent?.trim().startsWith(title) &&
                  one.closest("details:not([open])") === null &&
                  box.height > 0 &&
                  box.left >= edge.left - 0.5 &&
                  box.right <= edge.right + 0.5
                );
              });
              if (drawn.length === 0) return "folded";
              return drawn.every(
                (one) => one.closest('[data-slot="worked-for"]') !== null,
              )
                ? "in the line"
                : "in view";
            });
          }, titles);
        const shoot = async (page: Page, name: string) => {
          if (!shots) return;
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `${name}-${engine}-${theme}-${window.width}.png`),
            fullPage: true,
          });
        };

        test(`the guide it replaced folds and still opens, ${where}`, async () => {
          const page = await open(engine, theme, window, "replaced", LINK);
          try {
            await shoot(page, "guide-replaced");
            const titles = [REPLACED_GUIDE, REPLACING_GUIDE];
            expect(await cards(page, titles)).toEqual(["folded", "in view"]);
            await page
              .locator('[data-slot="worked-for"] summary')
              .first()
              .click();
            await style(page);
            await still(page);
            await shoot(page, "guide-replaced-opened");
            expect(await cards(page, titles)).toEqual([
              "in the line",
              "in view",
            ]);
          } finally {
            await page.close();
          }
        }, 60_000);

        test(`two questions keep both guides in view, ${where}`, async () => {
          const page = await open(engine, theme, window, "two", LINK);
          try {
            await shoot(page, "two-questions");
            expect(
              await cards(page, [FIRST_QUESTION_GUIDE, SECOND_QUESTION_GUIDE]),
            ).toEqual(["in view", "in view"]);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
});

/**
 * A finished turn whose Bot looked things up for itself (its Bots, OpenBot's docs, twice) and drew one
 * card for the person (a guide), from the reporter's own thread (`LOOKUPS_TURN`): the lookups fold
 * into the turn's one closed line with its other steps, and open from it; the guide and the answer
 * stand in view. Found in dogfooding: "Your Bots" and two docs cards stood outside the fold, under
 * "Worked through 2 steps", as if they were the answer.
 */
describe.skipIf(!asked)(
  "lookups a Bot did for itself in a finished turn",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of WINDOWS) {
          const where = `in ${engine}, ${theme}, ${window.width}px`;

          test(`its lookups fold with its steps and only the card it showed stays in view, ${where}`, async () => {
            const page = await open(engine, theme, window, "lookups");
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `lookups-folded-${engine}-${theme}-${window.width}.png`,
                  ),
                  fullPage: true,
                });
              }
              const read = () =>
                page.evaluate(
                  ([guide, link, answer, looked, passage]) => {
                    const column = document.querySelector(
                      "[data-transcript-column]",
                    );
                    if (!column) throw new Error("no transcript column");
                    const columnBox = column.getBoundingClientRect();
                    /** Whether the element is drawn on screen, outside any closed fold. */
                    const shown = (element: Element) => {
                      const box = element.getBoundingClientRect();
                      return (
                        element.closest("details:not([open])") === null &&
                        box.height > 0 &&
                        box.left >= columnBox.left - 0.5 &&
                        box.right <= columnBox.right + 0.5
                      );
                    };
                    const all = (selector: string, text: string) =>
                      [
                        ...column.querySelectorAll<HTMLElement>(selector),
                      ].filter((one) =>
                        one.textContent?.trim().startsWith(text),
                      );
                    const lines = [
                      ...column.querySelectorAll<HTMLDetailsElement>(
                        '[data-slot="worked-for"] details',
                      ),
                    ].filter((line) => !line.parentElement?.closest("details"));
                    const inLine = (element: Element) =>
                      element.closest('[data-slot="worked-for"]') !== null;
                    const top = (element: Element | undefined) =>
                      element?.getBoundingClientRect().top ?? -1;
                    const guideTitle = all("p, span, div, h3, h4", guide).at(
                      -1,
                    );
                    return {
                      lines: lines.map((line) => ({
                        open: line.open,
                        bottom:
                          line.querySelector("summary")?.getBoundingClientRect()
                            .bottom ?? -1,
                      })),
                      guide: guideTitle
                        ? shown(guideTitle) && !inLine(guideTitle)
                        : false,
                      guideTop: top(guideTitle),
                      link: all("a", link).some(
                        (one) => shown(one) && !inLine(one),
                      ),
                      answer: all("p, li", answer).some(
                        (one) => shown(one) && !inLine(one),
                      ),
                      // Anything of a lookup's card on screen, and where it is drawn.
                      looked: all("p, span, div, h3, h4", looked).map(
                        (one) => ({
                          shown: shown(one),
                          inLine: inLine(one),
                        }),
                      ),
                      passage: all("p, span, div, h3, h4", passage).map(
                        (one) => ({ shown: shown(one), inLine: inLine(one) }),
                      ),
                      sideways:
                        (column.closest(
                          '[data-slot="message-scroller-viewport"]',
                        )?.scrollWidth ?? 0) -
                        (column.closest(
                          '[data-slot="message-scroller-viewport"]',
                        )?.clientWidth ?? 0),
                    };
                  },
                  [
                    SHOWN_GUIDE,
                    SHOWN_GUIDE_LINK,
                    LOOKUPS_ANSWER_LEAD,
                    LOOKED_UP_BOT,
                    LOOKED_UP_PASSAGE,
                  ] as const,
                );
              const placed = await read();
              // The card it showed and its answer are in view, outside the line.
              expect(placed.guide).toBe(true);
              expect(placed.link).toBe(true);
              expect(placed.answer).toBe(true);
              // Its lookups are nowhere on screen: not a Bot of the list, not a docs passage.
              for (const one of [...placed.looked, ...placed.passage])
                expect(one.shown).toBe(false);
              // One closed line of steps, above the card it showed.
              expect(placed.lines).toHaveLength(1);
              expect(placed.lines[0]?.open).toBe(false);
              expect(placed.lines[0]?.bottom).toBeLessThanOrEqual(
                placed.guideTop,
              );
              expect(placed.sideways).toBeLessThanOrEqual(0);

              // Opened, the line holds the lookups' own cards.
              await page
                .locator('[data-slot="worked-for"] summary')
                .first()
                .click();
              await page.waitForFunction(
                (bot) =>
                  [
                    ...document.querySelectorAll('[data-slot="worked-for"] *'),
                  ].some(
                    (one) =>
                      one.textContent?.trim().startsWith(bot) &&
                      one.getBoundingClientRect().height > 0,
                  ),
                LOOKED_UP_BOT,
              );
              const opened = await read();
              expect(opened.looked.some((one) => one.shown && one.inLine)).toBe(
                true,
              );
              if (shots)
                await page.screenshot({
                  path: join(
                    shots,
                    `lookups-opened-${engine}-${theme}-${window.width}.png`,
                  ),
                  fullPage: true,
                });
            } finally {
              await page.close();
            }
          }, 60_000);
        }
  },
);
