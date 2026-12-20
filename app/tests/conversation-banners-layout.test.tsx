import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";
import { steadyBox } from "../../tests/support/steady-box";
import { browserBuild } from "./browser-bundle";

/**
 * The cards over a conversation's composer never cover the conversation, and nothing stray is drawn
 * in the margin beside it, in a real browser.
 *
 * FROM AN END-TO-END RUN FOR 1.2.15: on a phone (390px) the "Get notified" card covered the end of
 * the Bot's answer, and a short dash stood in the transcript's left margin beside a turn's folded
 * steps: the rail of turns, whose two marks read as one (`RAIL_FROM_TURNS`). The conversation here
 * is two turns, the second ending on an answer after folded steps, and the cards come in after it is
 * drawn, as they do from the server: the actions allowed in it, and the offer to turn on
 * notifications. It is opened from its history, answered live (first message and next), and read a
 * little back from its end when a card comes in, which is what covered the answer: the view lost the
 * card's height at its bottom (`keepTheBottomEdge`). Once everything has settled, the answer's last
 * line is inside the transcript's view and clear of every card above the composer, by their boxes,
 * and nothing is drawn in the margin beside the column. A phone's width and a laptop's, light and
 * dark.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/conversation-banners-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as banners-<engine>-<theme>-<width>.png.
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
/** This computer's own address: a secure page, where the browser offers push as a real one does. */
const ORIGIN = "http://localhost:41973";
const LAST_LINE = "Reply here and I'll send the summary to the team.";
const THEMES = ["light", "dark"] as const;
const WINDOWS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];
type Theme = (typeof THEMES)[number];
/** How the conversation comes to be on screen; see the fixture. */
type Live = "first" | "next" | "reading" | null;
const HOW = {
  opened: "opened from its history",
  reading: "read a little back from its end",
  first: "as its first message is answered",
  next: "as its next message gets a short answer",
} as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "conversation-banners-layout.fixture.tsx"),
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

/** Two frames, so whatever a resize or a scroll set off has been laid out and painted. */
async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
}

/**
 * The stylesheet a live page carries from its first paint: built from the classes the finished
 * conversation draws, read once from the page opened from its history. A live page styled only once
 * its turn was over would lay itself out unstyled while it ran, and that is not what the app does.
 */
let sheet: string | null = null;

async function open(
  engine: string,
  theme: Theme,
  window: { width: number; height: number },
  live: Live = null,
): Promise<Page> {
  if (live && sheet === null) {
    const first = await open(engine, theme, window);
    const classes = await first.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    await first.close();
    sheet = await stylesheet([...new Set(classes)]);
  }
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  // A browser whose person hasn't been asked about notifications yet: what a first visit is, and
  // what a headless browser can't say on its own.
  await page.addInitScript(() => {
    if ("Notification" in window)
      Object.defineProperty(Notification, "permission", {
        configurable: true,
        get: () => "default",
      });
  });
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/conversation.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">${live && sheet ? `<style>${sheet}</style>` : ""}</head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?theme=${theme}${live ? `&live=${live}` : ""}`);
  if (live === "first" || live === "next")
    await page.locator("html[data-turn-over]").waitFor({ timeout: 30_000 });
  await page.getByText(LAST_LINE).waitFor({ timeout: 15_000 });
  await style(page);
  if (live === "reading") {
    // Back a little from the end with the wheel, as a reader does, the answer's end still in view.
    await page.evaluate(() => document.fonts.ready);
    await still(page);
    const view = page.locator('[data-slot="message-scroller-viewport"]');
    const box = await steadyBox(view);
    if (!box) throw new Error("no transcript view");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -60);
    await frames(page);
    await still(page);
    await frames(page);
    await page.evaluate(() => {
      document.documentElement.dataset.turnOver = "";
    });
  }
  await page.evaluate(() => document.fonts.ready);
  // The cards over the composer come in after the conversation is drawn.
  await page
    .getByRole("region", { name: "Allowed in this conversation" })
    .waitFor({ timeout: 15_000 });
  await page.locator("[data-notify-prompt]").waitFor({ timeout: 15_000 });
  await style(page);
  await still(page);
  await frames(page);
  return page;
}

describe.skipIf(!asked)("the cards over the composer and the margin", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS)
        for (const live of [null, "first", "next", "reading"] as const) {
          const how = live ?? "opened";
          const where = `${HOW[how]}, in ${engine}, ${theme}, ${window.width}px`;

          test(`the answer's last line is clear of every card, and nothing stray is in the margin, ${where}`, async () => {
            const page = await open(engine, theme, window, live);
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `banners-${how}-${engine}-${theme}-${window.width}.png`,
                  ),
                });
              }
              const placed = await page.evaluate((lastLine) => {
                const rect = (element: Element) => {
                  const box = element.getBoundingClientRect();
                  return {
                    top: box.top,
                    bottom: box.bottom,
                    left: box.left,
                    right: box.right,
                    width: box.width,
                    height: box.height,
                  };
                };
                const viewport = document.querySelector(
                  '[data-slot="message-scroller-viewport"]',
                );
                const column = document.querySelector(
                  "[data-transcript-column]",
                );
                const cards = document.querySelector(
                  '[data-slot="composer-column"]',
                );
                if (!viewport || !column || !cards)
                  throw new Error("no transcript or composer");
                const line = [
                  ...column.querySelectorAll<HTMLElement>("p"),
                ].find((one) => one.textContent?.includes(lastLine));
                if (!line) throw new Error("no last line");
                // Every card over the composer, and the composer itself.
                const over = [...cards.children]
                  .filter((card) => card.getBoundingClientRect().height > 0)
                  .map((card) => ({
                    name:
                      card.getAttribute("data-slot") ??
                      card.getAttribute("aria-label") ??
                      card.tagName,
                    ...rect(card),
                  }));
                /*
                 * Everything drawn in the scroller outside the transcript's column: a visible box
                 * that is no ancestor of the column and lies wholly beside it.
                 */
                const columnBox = column.getBoundingClientRect();
                const scroller = viewport.parentElement as HTMLElement;
                const beside = [...scroller.querySelectorAll<HTMLElement>("*")]
                  .filter((element) => {
                    if (element.contains(column)) return false;
                    const box = element.getBoundingClientRect();
                    if (box.width === 0 || box.height === 0) return false;
                    const style = getComputedStyle(element);
                    if (
                      style.visibility === "hidden" ||
                      Number(style.opacity) === 0
                    )
                      return false;
                    return (
                      box.right <= columnBox.left + 0.5 ||
                      box.left >= columnBox.right - 0.5
                    );
                  })
                  .map((element) => ({
                    slot:
                      element
                        .closest("[data-slot]")
                        ?.getAttribute("data-slot") ?? "",
                    nav:
                      element.closest("nav")?.getAttribute("aria-label") ?? "",
                    html: element.outerHTML.slice(0, 160),
                    ...rect(element),
                  }));
                return {
                  line: rect(line),
                  view: rect(viewport),
                  over,
                  beside,
                  // The rail's marks on screen, each a turn.
                  marks: [
                    ...document.querySelectorAll('[data-slot="rail-mark"]'),
                  ].filter((mark) => mark.getBoundingClientRect().width > 0)
                    .length,
                };
              }, LAST_LINE);
              /*
               * Nothing drawn in the margin beside the column but the rail of turns, and the rail only
               * from three turns: two marks read as one stray dash (`RAIL_FROM_TURNS`). The next
               * message makes the third turn; the others are two.
               */
              expect(
                placed.beside
                  .filter((element) => element.nav !== "Turns")
                  .map(({ slot, html }) => ({ slot, html })),
              ).toEqual([]);
              expect(placed.marks).toBe(
                live === "next" && window.width >= 1024 ? 3 : 0,
              );
              // The answer's last line is in the transcript's view, whole.
              expect(placed.line.height).toBeGreaterThan(0);
              expect(placed.line.top).toBeGreaterThanOrEqual(placed.view.top);
              expect(placed.line.bottom).toBeLessThanOrEqual(
                placed.view.bottom + 0.5,
              );
              // And no card over the composer covers any of it.
              for (const card of placed.over) {
                const overlaps =
                  placed.line.bottom > card.top + 0.5 &&
                  placed.line.top < card.bottom - 0.5 &&
                  placed.line.right > card.left &&
                  placed.line.left < card.right;
                expect({ card: card.name, overlaps }).toEqual({
                  card: card.name,
                  overlaps: false,
                });
              }
            } finally {
              await page.close();
            }
          }, 60_000);
        }
});
