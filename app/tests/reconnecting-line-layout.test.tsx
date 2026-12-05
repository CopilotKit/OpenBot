import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { test } from "./renderer-crash";

/**
 * "Reconnecting…" on a turn's line, in a real browser.
 *
 * A Bot whose model connection drops tries again by itself, and its run says so
 * (`openbot.reconnecting`, then `openbot.reconnected`). The turn's line (`TurnLine`) says
 * "Reconnecting…" while it waits: the line that said "Thinking…", in the same place, size, colour and
 * shimmer, and nothing else on the page changes. Mid-turn it says so in the same place, above what
 * the Bot already said, and says "Writing…" again when the Bot carries on. reconnecting-line.test.tsx holds the behaviour; this is how it looks, in the
 * app's stylesheet, in a wide window and a phone-width one.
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
});

/** Styled for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

/** The conversation, the Bot thinking about the person's message. */
async function open(
  engine: string,
  theme: "light" | "dark",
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
    if (path === "/conversation.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, path.split("/").pop() ?? "");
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
  await page.getByText("Thinking…", { exact: true }).waitFor();
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

type Step = "dropped" | "back" | "words" | "more" | "finished";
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
    // What the running turn's line says, shimmering (`TurnLine`).
    const lines = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-slot="turn-line"][data-running] > summary .tool-line-running [role="status"]',
      ),
    ];
    const line = lines[0];
    if (!line) return { count: 0 };
    const box = line.getBoundingClientRect();
    const look = getComputedStyle(line);
    return {
      count: lines.length,
      text: line.textContent,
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

/** Where the Bot's words start, to see the turn's line sits above them. */
const wordsTop = (page: Page) =>
  page
    .getByText(SAID)
    .evaluate((element) => Math.round(element.getBoundingClientRect().top));

describe.skipIf(!asked)("Reconnecting… on the live line", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1000, height: 760 },
        { width: 390, height: 760 },
      ])
        test(`says Reconnecting… where it said Thinking, and goes when the Bot carries on, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          const name = `${engine}-${theme}-${window.width}`;
          try {
            const thinking = await liveLine(page);
            expect(thinking).toMatchObject({ count: 1, text: "Thinking…" });
            await shoot(page, "1-thinking", name);

            // The model's connection dropped: the same line, drawn the same, says so.
            await say(page, "dropped");
            await page.getByText("Reconnecting…").waitFor();
            await style(page);
            const waiting = await liveLine(page);
            await shoot(page, "2-reconnecting", name);
            expect(waiting).toEqual({
              ...thinking,
              text: "Reconnecting…",
            });
            expect(waiting).toMatchObject({ oneLine: true, sideways: false });

            // Back: Thinking again, in the same place.
            await say(page, "back");
            await page.getByText("Thinking…", { exact: true }).waitFor();
            expect(await liveLine(page)).toEqual(thinking);

            // The Bot speaks: the same line, in the same place, says it is writing.
            await say(page, "words");
            await page.getByText(SAID).waitFor();
            await style(page);
            expect(await liveLine(page)).toEqual({
              ...thinking,
              text: "Writing…",
            });
            await shoot(page, "3-words", name);

            // Its next model call drops: the same line, above its words, says so.
            await say(page, "dropped");
            await page.getByText("Reconnecting…").waitFor();
            await style(page);
            const midTurn = await liveLine(page);
            await shoot(page, "4-reconnecting-mid-turn", name);
            expect(midTurn).toMatchObject({
              count: 1,
              text: "Reconnecting…",
              top: thinking.top,
              left: thinking.left,
              size: thinking.size,
              color: thinking.color,
              weight: thinking.weight,
              oneLine: true,
              sideways: false,
            });
            expect(
              (midTurn as { top: number }).top < (await wordsTop(page)),
            ).toBe(true);

            // It carries on: the line says it is writing again, and the turn ends.
            await say(page, "more");
            await page.getByText("Costs held flat.").waitFor();
            await page
              .getByText("Reconnecting…")
              .waitFor({ state: "detached" });
            await style(page);
            expect(await liveLine(page)).toMatchObject({
              count: 1,
              text: "Writing…",
              top: thinking.top,
            });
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
});
