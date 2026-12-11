import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import {
  ANSWER_LEAD,
  BRIEF,
  EDIT_NOTE,
  PLAN,
} from "./one-card-per-artifact.replay";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * One card per artifact in a turn, in a real browser, from the real transcript, the app's renderers
 * and the app's stylesheet.
 *
 * Found in dogfooding: a Bot made a decision brief, said "The brief is ready. I'm checking the saved
 * version before handing it over." and read it back, and the turn showed the same "Document · v1"
 * card twice. Now, while the read-back runs, the brief's card is in view with the read's own line
 * under it; once it is answered the line is gone and the one card stays, whole, in the column, above
 * the answer. Opened again, that turn has its one card, and a turn that made a plan and then changed
 * it has one card at the version the change made, with what changed. Light and dark, a phone's width
 * and a laptop's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/one-card-per-artifact-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as one-card-<step>-<engine>-<theme>-<width>.png.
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
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "one-card-per-artifact.fixture.tsx")],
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
  search: string,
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
    if (path === "/card.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/card.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/${search}`);
  await page
    .locator('[data-slot="artifact-card"]')
    .first()
    .waitFor({ timeout: 15_000 });
  await settle(page);
  return page;
}

/** Styles what the page draws now, then waits until nothing on it moves. */
async function settle(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

type Box = {
  top: number;
  bottom: number;
  height: number;
  inside: boolean;
  folded: boolean;
};

/** Every artifact card on the page, with what it says and where it is; and where a text is. */
function measure(page: Page, texts: string[]) {
  return page.evaluate((texts) => {
    const column = document.querySelector("[data-transcript-column]");
    if (!column) throw new Error("no transcript column");
    const columnBox = column.getBoundingClientRect();
    const where = (element: Element): Box => {
      const box = element.getBoundingClientRect();
      return {
        top: box.top,
        bottom: box.bottom,
        height: box.height,
        inside:
          box.left >= columnBox.left - 0.5 &&
          box.right <= columnBox.right + 0.5,
        folded: element.closest("details:not([open])") !== null,
      };
    };
    const cards = [
      ...column.querySelectorAll<HTMLElement>('[data-slot="artifact-card"]'),
    ].map((card) => ({
      ...where(card),
      text: card.textContent ?? "",
      note:
        card.querySelector('[data-slot="artifact-card-note"]')?.textContent ??
        null,
    }));
    const found = Object.fromEntries(
      texts.map((text) => {
        const element = [
          ...column.querySelectorAll<HTMLElement>("p, li, span, strong"),
        ].find((one) => one.textContent?.trim().startsWith(text));
        return [text, element ? where(element) : null];
      }),
    );
    const scroller = column.closest('[data-slot="message-scroller-viewport"]');
    return {
      cards,
      found,
      sideways: scroller
        ? scroller.scrollWidth - scroller.clientWidth
        : document.documentElement.scrollWidth - innerWidth,
    };
  }, texts);
}

describe.skipIf(!asked)("one card per artifact in a turn", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const where = `in ${engine}, ${theme}, ${window.width}px`;
        const name = (step: string) =>
          `one-card-${step}-${engine}-${theme}-${window.width}`;

        test(`a brief read back while the turn runs is one card, and stays one when the read is answered, ${where}`, async () => {
          const page = await open(engine, theme, window, "?live");
          try {
            const reading = page.getByText("Reading an artifact", {
              exact: true,
            });
            await reading.waitFor({ timeout: 10_000 });
            await shoot(page, name("live"));
            const running = await measure(page, ["Reading an artifact"]);
            expect(running.cards).toHaveLength(1);
            expect(running.cards[0]?.text).toContain(BRIEF.title);
            expect(running.cards[0]?.text).toContain("Document · v1");
            const line = running.found["Reading an artifact"];
            expect(line).not.toBeNull();
            expect(line?.top ?? 0).toBeGreaterThanOrEqual(
              running.cards[0]?.bottom ?? Number.POSITIVE_INFINITY,
            );

            // The read answered and the turn over, as the stream hands them on.
            await page.evaluate(() =>
              (window as unknown as { finishTurn: () => void }).finishTurn(),
            );
            await reading.waitFor({ state: "detached", timeout: 10_000 });
            await page
              .getByText(ANSWER_LEAD, { exact: true })
              .waitFor({ timeout: 10_000 });
            await settle(page);
            await shoot(page, name("finished"));
            const done = await measure(page, [ANSWER_LEAD]);
            expect(done.cards).toHaveLength(1);
            const [card] = done.cards;
            expect(card?.text).toContain("Document · v1");
            expect(card?.folded).toBe(false);
            expect(card?.inside).toBe(true);
            expect(card?.height).toBeGreaterThan(100);
            const answer = done.found[ANSWER_LEAD];
            expect(answer?.folded).toBe(false);
            expect(answer?.top ?? 0).toBeGreaterThanOrEqual(card?.bottom ?? 0);
            expect(done.sideways).toBeLessThanOrEqual(0);
          } finally {
            await page.close();
          }
        }, 60_000);

        test(`opened again, each turn has one card for its artifact, at the version the turn reached, ${where}`, async () => {
          const page = await open(engine, theme, window, "");
          try {
            await page
              .locator('[data-slot="artifact-card"]')
              .nth(1)
              .waitFor({ timeout: 10_000 });
            await settle(page);
            await shoot(page, name("reloaded"));
            const placed = await measure(page, []);
            expect(placed.cards).toHaveLength(2);
            const [brief, plan] = placed.cards;
            expect(brief?.text).toContain(BRIEF.title);
            expect(brief?.text).toContain("Document · v1");
            expect(plan?.text).toContain(PLAN.title);
            expect(plan?.text).toContain("Document · v2");
            expect(plan?.note).toBe(EDIT_NOTE);
            expect(plan?.text).not.toContain("Updated since");
            for (const card of placed.cards) {
              expect(card.folded).toBe(false);
              expect(card.inside).toBe(true);
            }
            expect(placed.sideways).toBeLessThanOrEqual(0);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
});
