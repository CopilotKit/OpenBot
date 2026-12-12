import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A SUBTASK OPENBOT STOPPED AT ITS LIMIT, IN A REAL BROWSER, CLOSED AND OPENED, IN LIGHT AND DARK.
 *
 * Subagents work within a budget, and one that reaches it hands back what it found, marked partial;
 * its line says "Stopped at its limit", which limit, and its model steps, and a finished one's says
 * only its steps.
 * The conversation is bundled from subtask-partial.fixture.tsx with the app's own stylesheet:
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/subtask-partial-browser.test.ts
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, the engine Safari and OpenBot
 * Desktop on a Mac draw with. With OPENBOT_APP_SHOTS=<dir> each case is saved as
 * subtask-partial-<engine>-<theme>-<width>-<closed|open>.png.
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
const SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "subtask-partial.fixture.tsx")],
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

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package for ${id}`);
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
let script = "";
let css = "";

async function open(
  browser: Browser,
  theme: "light" | "dark",
  size: { width: number; height: number },
): Promise<Page> {
  const page = await browser.newPage({
    viewport: size,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
      });
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    // A subtask's own thread, read when its row opens: none here, as a thread not kept.
    return route.fulfill({ status: 404, body: "{}" });
  });
  await page.goto(`${ORIGIN}/?theme=${theme}`);
  await page.locator('[data-message-id="asked"]').first().waitFor();
  await still(page);
  return page;
}

/** The turn's work opened, so each subtask's row shows: every fold that is not a row of its own. */
async function openWork(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const fold of document.querySelectorAll("details:not([open])"))
      if (fold.parentElement?.localName !== "li")
        (fold.querySelector("summary") as HTMLElement | null)?.click();
  });
  await page.getByText("Subtask").first().waitFor();
  await still(page);
}

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      engine === "webkit"
        ? await playwright.webkit.launch()
        : await playwright.chromium.launch({ channel: "chromium" }),
    );
  const first = browsers.get(engines[0] ?? "chromium");
  if (!first) throw new Error("no browser");
  const page = await open(first, "light", SIZES[0]);
  try {
    await openWork(page);
    for (const summary of await page.locator("li details summary").all())
      await summary.click();
    css = await stylesheet(
      await page.evaluate(() => [
        ...new Set(
          [...document.querySelectorAll("[class]")].flatMap((element) => [
            ...element.classList,
          ]),
        ),
      ]),
    );
  } finally {
    await page.close();
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

describe.if(asked)("a subtask stopped at its limit, in a real browser", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const size of SIZES)
        test(`${engine}, ${theme}, ${size.width}px: the stopped subtask says so on its line, the finished one does not, closed and opened`, async () => {
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await open(browser, theme, size);
          try {
            await openWork(page);
            const lines = page.locator("li details > summary");
            const stopped = lines.filter({ hasText: "Stopped at its limit" });
            const finished = lines.filter({ hasText: "6 steps" });
            const stoppedCount = await stopped.count();
            const stoppedSays = await stopped.innerText();
            const finishedCount = await finished.count();
            const finishedSays = await finished.innerText();
            expect(stoppedCount).toBe(1);
            // The limit it reached, and its model steps: not its 50 tool calls.
            expect(stoppedSays).toContain(
              "Stopped at its limit: tool calls · 12 steps",
            );
            expect(finishedCount).toBe(1);
            expect(finishedSays).not.toContain("Stopped at its limit");
            // The line never runs past the window.
            const box = await stopped.boundingBox();
            if (!box)
              throw new Error("the stopped subtask's line is not drawn");
            expect(box.x + box.width).toBeLessThanOrEqual(size.width);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `subtask-partial-${engine}-${theme}-${size.width}-closed.png`,
                ),
                fullPage: true,
              });
            }
            await stopped.click();
            await page.locator("li details[open]").first().waitFor();
            await still(page);
            if (shots)
              await page.screenshot({
                path: join(
                  shots,
                  `subtask-partial-${engine}-${theme}-${size.width}-open.png`,
                ),
                fullPage: true,
              });
          } finally {
            await page.close();
          }
        }, 60_000);
});
