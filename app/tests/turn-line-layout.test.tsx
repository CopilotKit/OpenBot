import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";

/**
 * A conversation's turn is one line from send to done, and nothing in it moves but downward.
 *
 * Filmed on a real run replayed at its own pace, the turn was drawn one way while the Bot worked and
 * rebuilt another way when it finished: a "Thinking" line that came and went, each step a line of
 * its own, a chevron that pushed a row right, and at the end a "Worked through" line that took the
 * first step's place and moved what the Bot had said. Each frame was plausible; watched, the turn
 * jumped.
 *
 * The real transcript is drawn in a real browser, stage by stage as the run sends it (the fixture
 * beside this file), with the app's stylesheet: the turn's line stands where it stood when the
 * person sent from "Thinking" to "Google Calendar  worked through 2 steps"; what the Bot says on the way is where it
 * was when a next step makes it part of the line; and when the turn ends the line folds over its
 * rows and the answer is what is left under it. Light and dark, a phone's width and a laptop's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/turn-line-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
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
/** Every class the turn draws at any stage, styled once up front, so no stage waits on its CSS. */
let css = "";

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

async function open(
  engine: string,
  theme: Theme,
  size: { width: number; height: number },
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: size,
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
  await page.goto(ORIGIN);
  await page.locator('[data-slot="turn-line"]').waitFor();
  if (!css) {
    // Every stage's classes: drawn once each, gathered, and the page put back at its first stage.
    const classes = new Set<string>();
    const stages = await page.evaluate(() => window.stages);
    for (let at = 0; at < stages; at += 1) {
      await page.evaluate((n) => window.stage(n), at);
      await page.locator(`main[data-stage="${at}"]`).waitFor();
      for (const name of await page.evaluate(() =>
        [...document.querySelectorAll("[class]")].flatMap((element) => [
          ...element.classList,
        ]),
      ))
        classes.add(name);
    }
    css = await stylesheet([...classes]);
    await page.close();
    return open(engine, theme, size);
  }
  await page.addStyleTag({ content: css });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** Draws a stage and waits until it is drawn and still. */
async function stage(page: Page, at: number) {
  await page.evaluate((n) => window.stage(n), at);
  await page.locator(`main[data-stage="${at}"]`).waitFor();
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => done(null))),
  );
  await still(page);
}

/** Where the turn's line is, what it says, and whether it is open. */
function turnLine(page: Page) {
  return page.evaluate(() => {
    const details = document.querySelector<HTMLDetailsElement>(
      '[data-slot="turn-line"]',
    );
    const summary = details?.querySelector(":scope > summary");
    if (!details || !summary) throw new Error("no turn line");
    const box = summary.getBoundingClientRect();
    return {
      top: box.top,
      bottom: box.bottom,
      text: summary.textContent ?? "",
      open: details.open,
      // Lines of their own saying the Bot is thinking, beside the turn's line.
      thinkingLines: [...document.querySelectorAll('[role="status"]')].filter(
        (status) =>
          /Thinking/.test(status.textContent ?? "") &&
          status.closest('[data-slot="turn-line"]') === null,
      ).length,
    };
  });
}

/** The top of the Bot's words that begin so, wherever they are drawn: in the line or under it. */
function wordsTop(page: Page, begins: string) {
  return page.evaluate((begins) => {
    const words = [...document.querySelectorAll("[data-reply-prose]")].find(
      (prose) => (prose.textContent ?? "").startsWith(begins),
    );
    if (!words) throw new Error(`no words beginning "${begins}"`);
    return words.getBoundingClientRect().top;
  }, begins);
}

/**
 * How a step's row in the turn's line looks, by its words: where they start, their size and ink, the
 * mark before them, the row's height, and whether anything on it sits in a circle.
 */
function rowLook(page: Page, words: string) {
  return page.evaluate((words) => {
    const line = document.querySelector('[data-slot="turn-line"]');
    const label = [...(line?.querySelectorAll("span") ?? [])].find(
      (span) => span.childElementCount === 0 && span.textContent === words,
    );
    if (!label) throw new Error(`no row reading "${words}"`);
    const row =
      label.closest("summary") ??
      label.closest('[data-slot="tool-line"]') ??
      label.closest("li");
    if (!row) throw new Error(`"${words}" is not on a row`);
    // The mark is what stands just before the words: an icon, or an app's logo.
    const mark = label.previousElementSibling?.getBoundingClientRect();
    const style = getComputedStyle(label);
    return {
      left: label.getBoundingClientRect().left,
      fontSize: style.fontSize,
      colour: style.color,
      markWidth: mark ? Math.round(mark.width) : null,
      height: Math.round(row.getBoundingClientRect().height),
      circled: row.querySelector(".rounded-full") !== null,
    };
  }, words);
}

/** "Looked for a tool" is one more row of the list, as "List events" is: the same in every way. */
async function oneList(page: Page) {
  const looked = await rowLook(page, "Looked for a tool");
  const listed = await rowLook(page, "List events");
  expect(Math.abs(looked.left - listed.left)).toBeLessThan(0.5);
  expect(looked.fontSize).toBe(listed.fontSize);
  expect(looked.colour).toBe(listed.colour);
  expect(looked.markWidth).toBe(16);
  expect(listed.markWidth).toBe(16);
  expect(looked.height).toBe(listed.height);
  expect(looked.circled).toBe(false);
}

/**
 * How "Thinking" looks on the turn's line, against the conversation's own "Thinking" line as main
 * draws it: a paragraph, small and muted, shimmering across the column.
 */
function thinkingLook(page: Page) {
  return page.evaluate(() => {
    const summary = document.querySelector('[data-slot="turn-line"] > summary');
    const words = summary?.querySelector('[role="status"]');
    const band = words?.closest(".tool-line-running");
    if (!summary || !words || !band) throw new Error("no shimmering Thinking");
    // main's own line, drawn beside it for the comparison, then taken away.
    const main = document.createElement("p");
    main.className = "tool-line-running text-muted-foreground text-sm";
    main.textContent = "Thinking";
    summary.parentElement?.after(main);
    const look = (element: Element) => {
      const style = getComputedStyle(element);
      return [
        style.fontSize,
        style.lineHeight,
        style.color,
        style.fontWeight,
        style.fontFamily,
      ];
    };
    const ours = look(words);
    const theirs = look(main);
    main.remove();
    // Every mark drawn beside the words: nothing but the chevron's hidden room.
    const marks = [...summary.querySelectorAll("svg, img")].filter(
      (mark) =>
        getComputedStyle(mark.closest(".tool-line-chevron") ?? mark)
          .visibility !== "hidden" && !mark.closest(".tool-line-chevron"),
    ).length;
    return {
      word: words.textContent,
      same: JSON.stringify(ours) === JSON.stringify(theirs),
      shimmer: getComputedStyle(band).animationName,
      bandShare:
        band.getBoundingClientRect().width /
        summary.getBoundingClientRect().width,
      marks,
    };
  });
}

describe.skipIf(!asked)("a conversation's turn, from send to done", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const size of WINDOWS) {
        const where = `in ${engine}, ${theme}, ${size.width}px`;

        test(`its line stands where it was made, and nothing in it moves but down, ${where}`, async () => {
          const page = await open(engine, theme, size);
          try {
            const stages = await page.evaluate(() => window.stages);
            const lines: Awaited<ReturnType<typeof turnLine>>[] = [];
            const saidOnTheWay: number[] = [];
            for (let at = 0; at < stages; at += 1) {
              await stage(page, at);
              lines.push(await turnLine(page));
              // Sent: "Thinking" alone, in the conversation's own face, shimmering across the line.
              if (at === 0)
                expect(await thinkingLook(page)).toMatchObject({
                  word: "Thinking",
                  same: true,
                  marks: 0,
                });
              // From when it is said until the turn ends and the line folds over it.
              if (at >= 3 && at < stages - 1)
                saidOnTheWay.push(await wordsTop(page, "Tomorrow is Sunday"));
              // Both steps done, the turn still running: the list as it is watched.
              if (at === 5) await oneList(page);
            }
            const [first] = lines;
            if (!first) throw new Error("no stages");
            // Made when the person sent, saying so, and the only thing that says it.
            expect(first.text).toContain("Thinking");
            for (const line of lines) {
              expect(Math.abs(line.top - first.top)).toBeLessThan(0.5);
              expect(line.thinkingLines).toBe(0);
            }
            // Open while the Bot works, saying what it is doing; folded once it is done.
            expect(lines[4]?.text).toContain("Using Googlecalendar…");
            for (const line of lines.slice(1, -1)) expect(line.open).toBe(true);
            const done = lines.at(-1);
            expect(done?.open).toBe(false);
            // After the app's name, what was done goes on in lower case.
            expect(done?.text).toContain("worked through 2 steps");
            // What the Bot said on the way, below the line, is where it was once a step makes it part
            // of the line, and stays there while the turn runs.
            const [whenSaid] = saidOnTheWay;
            for (const top of saidOnTheWay)
              expect(Math.abs(top - (whenSaid ?? 0))).toBeLessThan(0.5);
            // Opened again, it is the same list.
            await page.locator('[data-slot="turn-line"] > summary').click();
            await still(page);
            await oneList(page);
            await page.locator('[data-slot="turn-line"] > summary').click();
            await still(page);
            // The answer is what is left under the folded line: the gap between the line's rows.
            const answerTop = await wordsTop(page, "Tomorrow you have");
            expect(Math.round(answerTop - (done?.bottom ?? 0))).toBeGreaterThan(
              4,
            );
            expect(Math.round(answerTop - (done?.bottom ?? 0))).toBeLessThan(
              24,
            );
          } finally {
            await page.close();
          }
        }, 120_000);
      }
});
