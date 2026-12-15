import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

/**
 * The retry countdown on a turn's live line, in a real browser.
 *
 * A Bot whose model call doesn't get through tries again by itself, and its run says so
 * (`openbot.reconnecting`, then `openbot.reconnected`). The live line counts the wait down while it
 * waits, "Retrying in 8s · attempt 2/10": the line that said "Thinking", in the same place, size,
 * colour and shimmer, on one line even in the narrowest phone, and nothing else on the page
 * changes. Mid-turn it comes back under what the Bot already said, and goes when the Bot carries
 * on. reconnecting-line.test.tsx holds the behaviour; this is how it looks, in the app's
 * stylesheet, in a wide window and phone-width ones.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/reconnecting-line-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as reconnecting-<step>-<engine>-<theme>-<width>.png.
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
const ASKED = "Summarize this quarter's numbers for the board.";
const SAID =
  "Revenue grew 12% on last quarter, led by the two new enterprise contracts.";

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [
      join(import.meta.dir, "reconnecting-line-layout.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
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

/** Styled for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

/**
 * The moment the page is drawn at, on its own clock, never the real one (browser-clock-pinned.test.ts).
 * A usage limit's reset is said as a time of day, today's ("continuing at 2:45 PM") or, past midnight,
 * with its day ("Wed 2:45 AM"); on the real clock the test met the day's words only when CI ran within
 * a few hours of midnight, and went red then. At midday, 2 h 45 m on is today and 23 h on is tomorrow,
 * as each step means. Made in the test's own time zone, which the browser shares. Set only where a
 * time of day is said: the countdown's own test needs its seconds to pass.
 */
const MIDDAY = new Date(2026, 11, 15, 12, 0);

/** The conversation, the Bot thinking about the person's message. */
async function open(
  engine: string,
  theme: "light" | "dark",
  window: { width: number; height: number },
  /**
   * The moment the page's Date says, set before anything on it reads the clock (the countdown keeps
   * the `Date.now` it loaded with); its timers run as usual. Left out, the real clock.
   */
  at?: Date,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  if (at) await page.clock.setFixedTime(at);
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/conversation.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // Nothing on the side reaches a server here.
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?theme=${theme}`);
  await page.getByText(ASKED).waitFor({ timeout: 15_000 });
  await page.getByText("Thinking", { exact: true }).waitFor();
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

type Step =
  | "dropped"
  | "outage"
  | "limited"
  | "limited-tomorrow"
  | "back"
  | "words"
  | "more"
  | "step"
  | "finished"
  | "resumes";
const say = (page: Page, step: Step) =>
  page.evaluate(
    (next) =>
      (window as unknown as { __say: (step: string) => void }).__say(next),
    step,
  );

async function shoot(page: Page, step: string, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `reconnecting-${step}-${name}.png`),
  });
}

/** How the turn's live line is drawn, and how many there are. Only `count` when there is none. */
type LiveLine = {
  count: number;
  text?: string | null;
  left?: number;
  top?: number;
  height?: number;
  size?: string;
  color?: string;
  weight?: string;
  oneLine?: boolean;
  sideways?: boolean;
};

function liveLine(page: Page): Promise<LiveLine> {
  return page.evaluate((): LiveLine => {
    const lines = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="status"].tool-line-running',
      ),
    ];
    const line = lines[0];
    if (!line) return { count: 0 };
    const box = line.getBoundingClientRect();
    const look = getComputedStyle(line);
    return {
      count: lines.length,
      text: (line.querySelector('[aria-hidden="true"]') ?? line).textContent,
      left: Math.round(box.left),
      top: Math.round(box.top),
      height: Math.round(box.height),
      size: look.fontSize,
      color: look.color,
      weight: look.fontWeight,
      oneLine: box.height < Number.parseFloat(look.lineHeight) * 1.5,
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

/** Where the Bot's words end, to see the live line sits under them. */
const wordsBottom = (page: Page) =>
  page
    .getByText(SAID)
    .evaluate((element) => Math.round(element.getBoundingClientRect().bottom));

/** The countdown the fixture's wait shows, at whatever second it is on. */
const RETRYING = /^Retrying (in [1-8]s|now) · attempt 2\/10$/;

describe.skipIf(!asked)("The retry countdown on the live line", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1000, height: 760 },
        { width: 360, height: 760 },
        { width: 320, height: 640 },
      ])
        test(`counts the wait down where it said Thinking, and goes when the Bot carries on, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          const name = `${engine}-${theme}-${window.width}`;
          try {
            const thinking = await liveLine(page);
            expect(thinking).toMatchObject({ count: 1, text: "Thinking" });
            await shoot(page, "1-thinking", name);

            // The model call didn't get through: the same line, drawn the same, counts it down.
            await say(page, "dropped");
            await page.getByText(RETRYING).waitFor();
            await style(page);
            const waiting = await liveLine(page);
            await shoot(page, "2-retrying", name);
            expect(waiting.text).toMatch(RETRYING);
            expect(waiting).toEqual({ ...thinking, text: waiting.text });
            expect(waiting).toMatchObject({ oneLine: true, sideways: false });

            // A second later it has counted down, and nothing else moved: even figures.
            const width = (at: Page) =>
              at
                .locator('[role="status"].tool-line-running')
                .evaluate((line) => {
                  const range = document.createRange();
                  range.selectNodeContents(line);
                  return range.getBoundingClientRect().width;
                });
            const before = { text: waiting.text, width: await width(page) };
            await page.waitForFunction((was) => {
              const line = document.querySelector(
                '[role="status"].tool-line-running',
              );
              return (
                (line?.querySelector('[aria-hidden="true"]') ?? line)
                  ?.textContent !== was
              );
            }, before.text);
            const after = await liveLine(page);
            expect(after.text).toMatch(RETRYING);
            expect(after).toEqual({ ...waiting, text: after.text });
            if (
              /in [1-9]s/.test(before.text ?? "") &&
              /in [1-9]s/.test(after.text ?? "")
            )
              expect(await width(page)).toBeCloseTo(before.width, 0);

            // Back: Thinking again, in the same place.
            await say(page, "back");
            await page.getByText("Thinking", { exact: true }).waitFor();
            expect(await liveLine(page)).toEqual(thinking);

            // The Bot speaks; nothing else says it is working.
            await say(page, "words");
            await page.getByText(SAID).waitFor();
            await style(page);
            expect(await liveLine(page)).toEqual({ count: 0 });
            await shoot(page, "3-words", name);

            // Its next model call drops: the line comes back under its words.
            await say(page, "dropped");
            await page.getByText(RETRYING).waitFor();
            await style(page);
            const midTurn = await liveLine(page);
            await shoot(page, "4-retrying-mid-turn", name);
            expect(midTurn.text).toMatch(RETRYING);
            expect(midTurn).toMatchObject({
              count: 1,
              left: thinking.left,
              size: thinking.size,
              color: thinking.color,
              weight: thinking.weight,
              oneLine: true,
              sideways: false,
            });
            expect(
              (midTurn as { top: number }).top >= (await wordsBottom(page)),
            ).toBe(true);

            // It carries on: the line is gone, and the turn ends.
            await say(page, "more");
            await page.getByText("Costs held flat.").waitFor();
            await page.getByText(RETRYING).waitFor({ state: "detached" });
            await style(page);
            expect(await liveLine(page)).toEqual({ count: 0 });
            // The new words finish fading in before they are shot.
            await page.waitForFunction(() =>
              [
                ...document.querySelectorAll('[data-slot="message-arriving"]'),
              ].every((row) => getComputedStyle(row).opacity === "1"),
            );
            await shoot(page, "5-cleared", name);
            await say(page, "finished");
          } finally {
            await page.close();
          }
        }, 90_000);

  /*
   * A WAIT BOUNDED BY TIME, as any Bot may send one over `openbot.reconnecting`: minutes for an
   * outage, and a plan's usage limit until it resets, which says when the Bot continues. The same line, drawn the same as Thinking,
   * on one line at the narrowest width.
   */
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1000, height: 760 },
        { width: 360, height: 760 },
        { width: 320, height: 640 },
      ])
        test(`a long wait counts in minutes, and a usage limit says when it continues, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window, MIDDAY);
          const name = `${engine}-${theme}-${window.width}`;
          try {
            const thinking = await liveLine(page);
            for (const [step, words] of [
              ["outage", /^Retrying in 4m \d+s$/],
              ["limited", /^Usage limit · continuing at \d/],
              // A reset tomorrow names the day, the longest the line gets.
              [
                "limited-tomorrow",
                /^Usage limit · continuing at [A-Z][a-z]{2},?\s/,
              ],
            ] as const) {
              await say(page, step);
              await page.getByText(words).waitFor();
              await style(page);
              const waiting = await liveLine(page);
              await shoot(page, `8-${step}`, name);
              expect(waiting.text).toMatch(words);
              expect(waiting).toEqual({ ...thinking, text: waiting.text });
              expect(waiting).toMatchObject({ oneLine: true, sideways: false });
              await say(page, "back");
              await page.getByText("Thinking", { exact: true }).waitFor();
            }
            await say(page, "finished");
          } finally {
            await page.close();
          }
        }, 90_000);

  /*
   * A USAGE LIMIT THAT SAYS WHEN IT RESETS ENDS THE RUN, AND THE TURN GOES ON BY ITSELF THEN. The
   * turn's notice says when, in the app's own notice row: a clock in muted ink, the time, and Stop,
   * with no warning and no Carry on; at a phone's width Stop drops to a line of its own and nothing
   * runs off the side. Stop says the turn was stopped.
   */
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1000, height: 760 },
        { width: 360, height: 760 },
        { width: 320, height: 640 },
      ])
        test(`a usage limit that ends the run says when the turn goes on, with Stop, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window, MIDDAY);
          const name = `${engine}-${theme}-${window.width}`;
          try {
            await say(page, "resumes");
            const row = page.getByRole("group", { name: "How the turn ended" });
            await row.and(page.locator('[data-ending="resumes"]')).waitFor();
            await style(page);
            await shoot(page, "9-resumes", name);
            const drawn = await row.evaluate((element) => {
              const status = element.querySelector('[role="status"]');
              const stop = [...element.querySelectorAll("button")].find(
                (button) => button.textContent === "Stop",
              );
              const box = (node: Element | null | undefined) =>
                node?.getBoundingClientRect();
              const said = box(status);
              const look = status ? getComputedStyle(status) : null;
              return {
                text: status?.textContent ?? null,
                alerts: element.querySelectorAll('[role="alert"]').length,
                carryOn: [...element.querySelectorAll("button")].some(
                  (button) => button.textContent === "Carry on",
                ),
                stop: Boolean(stop),
                stopInside:
                  !!stop &&
                  (box(stop)?.right ?? Infinity) <=
                    element.getBoundingClientRect().right + 0.5,
                oneLine:
                  !!said &&
                  !!look &&
                  said.height < Number.parseFloat(look.lineHeight) * 1.5,
                sideways: document.documentElement.scrollWidth > innerWidth,
              };
            });
            expect(drawn).toMatchObject({
              alerts: 0,
              carryOn: false,
              stop: true,
              stopInside: true,
              // One line from a phone's width up; at 320 px it wraps inside its card, as every ended turn's notice does.
              oneLine: window.width >= 360 ? true : expect.any(Boolean),
              sideways: false,
            });
            expect(drawn.text).toMatch(/^Usage limit · continuing at \d/);

            await row.getByRole("button", { name: "Stop" }).click();
            await row.and(page.locator('[data-ending="stopped"]')).waitFor();
            await style(page);
            await shoot(page, "10-resume-stopped", name);
          } finally {
            await page.close();
          }
        }, 90_000);

  /*
   * After a step, the turn is one folded work line that says "Thinking" between steps, and no line
   * is drawn under it: the countdown is said on that line, its icons kept, on one line.
   */
  for (const engine of engines)
    for (const window of [
      { width: 1000, height: 760 },
      { width: 360, height: 760 },
      { width: 320, height: 640 },
    ])
      test(`counts the wait down on the turn's work line after a step, in ${engine}, ${window.width}px`, async () => {
        const page = await open(engine, "light", window);
        const name = `${engine}-light-${window.width}`;
        const status = page.locator('[data-slot="worked-for"] [role="status"]');
        try {
          await say(page, "step");
          await page.waitForFunction(
            () =>
              document.querySelector('[data-slot="worked-for"] [role="status"]')
                ?.textContent === "Thinking",
          );
          await style(page);
          const box = () =>
            status.evaluate((line) => {
              const at = line.getBoundingClientRect();
              const look = getComputedStyle(line);
              return {
                top: Math.round(at.top),
                left: Math.round(at.left),
                oneLine: at.height < Number.parseFloat(look.lineHeight) * 1.5,
                fits: at.right <= innerWidth,
                sideways: document.documentElement.scrollWidth > innerWidth,
              };
            });
          const thinking = await box();
          await shoot(page, "6-step-thinking", name);

          await say(page, "dropped");
          await page.getByText(RETRYING).waitFor();
          await style(page);
          await expectSettled(() => status.count()).toBe(1);
          await expectSettled(() => status.textContent()).toMatch(RETRYING);
          expect(await box()).toEqual({
            ...thinking,
            oneLine: true,
            fits: true,
            sideways: false,
          });
          await shoot(page, "7-step-retrying", name);

          await say(page, "back");
          await page.getByText(RETRYING).waitFor({ state: "detached" });
          await expectSettled(() => status.textContent()).toBe("Thinking");
          await say(page, "finished");
        } finally {
          await page.close();
        }
      }, 90_000);
});
