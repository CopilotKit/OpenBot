import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";

/**
 * A conversation turn is one line under the person's message, from the moment they send it to its
 * answer and after, and the line never moves: only its words and its mark change.
 *
 * Filmed from a real run ("what's on my calendar tomorrow?"), a turn was drawn one way while the
 * Bot worked and rebuilt another way once it ended: a "Thinking" paragraph, a line for the tool
 * search in a gray disc, "Thinking" again, a line for the app's step with no logo that jumped left
 * when its logo came, a chevron that pushed it right when the step was done, and at the end one
 * "Worked through 2 steps" line rebuilt in the place of the first step, above what the Bot had said
 * on the way. Every frame was plausible; every transition jumped.
 *
 * The real transcript is drawn in a real browser, bundled from the fixture beside this file, with
 * the app's stylesheet, and stepped through the run's moments: sent, looking for a tool, thinking,
 * listing events, thinking, answering, done. At each one there is one line, the first thing under
 * the person's message, with its mark and its words where they were at the first moment, and the
 * message above it where it was. A phone's width and a laptop's, light and dark.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/turn-line-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each moment is saved as turn-line-<engine>-<theme>-<width>-<n>.png.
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

/** What the line says at each moment of the run, in order. */
const SAYS = [
  /^ThinkingIn progress$/,
  /^Looking for a tool…/,
  /^ThinkingIn progress$/,
  /^Using Googlecalendar…|^Using Google Calendar…/,
  /^ThinkingIn progress$/,
  // The app's name, then what was done, on the sentence.
  /^Google ?[Cc]alendarworked through 2 steps/,
  /^Google ?[Cc]alendarworked through 2 steps/,
];

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "turn-line-layout.fixture.tsx")],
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
    if (path === "/turn.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/turn.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator('[data-slot="worked-for"]').waitFor();
  await page.evaluate(() => document.fonts.ready);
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

/** Styles the classes the page draws now: each moment can draw some the one before did not. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

/** Draws the turn as it stood at one moment of its run, styled and settled. */
async function moment(page: Page, n: number) {
  await page.evaluate((n) => window.__moment?.(n), n);
  await page.locator(`main[data-moment="${n}"]`).waitFor();
  await style(page);
  await still(page);
}

/** Where the person's message, the turn's line, its mark and its words are, and what it says. */
function measure(page: Page) {
  return page.evaluate(() => {
    const lines = [...document.querySelectorAll('[data-slot="worked-for"]')];
    const line = lines[0];
    if (!line) throw new Error("no turn line");
    const mark = line.querySelector("span.self-center");
    const words = mark?.nextElementSibling;
    if (!mark || !words) throw new Error("the line has no mark or no words");
    const asked = [...document.querySelectorAll("[data-message-id]")].find(
      (row) => row.textContent?.includes("what's on my calendar tomorrow?"),
    );
    if (!asked) throw new Error("no message");
    // The line is the first thing under the message: no row of the turn is drawn between them.
    const row = line.closest("[data-message-id]");
    const rows = [...document.querySelectorAll("[data-message-id]")];
    const round = (value: number) => Math.round(value * 10) / 10;
    return {
      lines: lines.length,
      next: rows.indexOf(row as Element) - rows.indexOf(asked),
      // Its words, after its mark (an app with no logo yet draws its initial there).
      says: (mark.parentElement?.textContent ?? "")
        .slice(mark.textContent?.length ?? 0)
        .trim(),
      top: round(line.getBoundingClientRect().top),
      markLeft: round(mark.getBoundingClientRect().left),
      markWidth: round(mark.getBoundingClientRect().width),
      wordsLeft: round(words.getBoundingClientRect().left),
      askedTop: round(asked.getBoundingClientRect().top),
    };
  });
}

/**
 * While the line says "Thinking": its words look exactly as main's "Thinking" under a message does
 * (a `<p className="tool-line-running text-muted-foreground text-sm">`, drawn here beside it to
 * compare), with no icon beside them, and the shimmer sweeps the line, not the one word.
 */
function thinkingLook(page: Page) {
  return page.evaluate(() => {
    const line = document.querySelector('[data-slot="worked-for"]');
    const words = line?.querySelector('[role="status"]');
    const shimmer = words?.closest(".tool-line-running");
    if (!line || !words || !shimmer) throw new Error("no Thinking line");
    const main = document.createElement("p");
    main.className = "tool-line-running text-muted-foreground text-sm";
    main.textContent = "Thinking";
    line.parentElement?.append(main);
    const look = (element: Element) => {
      const style = getComputedStyle(element);
      return [
        style.fontFamily,
        style.fontSize,
        style.fontWeight,
        style.lineHeight,
        style.letterSpacing,
        style.color,
      ];
    };
    const result = {
      words: words.textContent,
      look: look(words),
      main: look(main),
      // Nothing in the mark's room: the chevron is the line's, not a mark beside the word.
      icons: line.querySelectorAll("span.self-center svg, span.self-center img")
        .length,
      shimmerShare:
        shimmer.getBoundingClientRect().width /
        line.getBoundingClientRect().width,
    };
    main.remove();
    return result;
  });
}

describe.skipIf(!asked)("a conversation turn's one line", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const size of WINDOWS)
        test(`stays where it was made, from send to done, ${engine}, ${theme}, ${size.width}px`, async () => {
          const page = await open(engine, theme, size);
          const count = await page.evaluate(() => window.__moments ?? 0);
          expect(count).toBe(SAYS.length);
          const seen: Awaited<ReturnType<typeof measure>>[] = [];
          for (let n = 0; n < count; n += 1) {
            await moment(page, n);
            seen.push(await measure(page));
            if (n === 0 || n === 2 || n === 4) {
              const thinking = await thinkingLook(page);
              const said = `at moment ${n}`;
              expect(thinking.words, said).toBe("Thinking");
              expect(thinking.look, said).toEqual(thinking.main);
              expect(thinking.icons, said).toBe(0);
              expect(thinking.shimmerShare, said).toBeGreaterThan(0.8);
            }
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `turn-line-${engine}-${theme}-${size.width}-${n}.png`,
                ),
              });
            }
          }
          const [first] = seen;
          if (!first) throw new Error("no moments");
          seen.forEach((now, n) => {
            const said = `at moment ${n}, "${now.says}"`;
            expect(now.says, said).toMatch(SAYS[n] as RegExp);
            // One line, right under the message, at every moment.
            expect(now.lines, said).toBe(1);
            expect(now.next, said).toBe(1);
            // Nothing moves: not the message, not the line, not its mark, not its words.
            expect(Math.abs(now.askedTop - first.askedTop), said).toBeLessThan(
              1,
            );
            expect(Math.abs(now.top - first.top), said).toBeLessThan(1);
            expect(Math.abs(now.markLeft - first.markLeft), said).toBeLessThan(
              1,
            );
            expect(
              Math.abs(now.markWidth - first.markWidth),
              said,
            ).toBeLessThan(1);
            expect(
              Math.abs(now.wordsLeft - first.wordsLeft),
              said,
            ).toBeLessThan(1);
          });
          await page.close();
        }, 60_000);
});
