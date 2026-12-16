import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import {
  DRAFTS_DONE,
  EMAIL_DONE,
  EMAIL_GAVE_UP,
  MISSING_FILE_DONE,
} from "./recovered-step-issues.data";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A step that didn't work and that the Bot got past in the same turn, in a real browser.
 *
 * FOUND IN STAGING PARITY RUNS. A Bot looked a Gmail draft up by an id Gmail no longer knew, listed
 * the drafts and wrote the email; another was told to read its drafts from its workspace rather than
 * /tmp, and put them in the Google Doc it then made. Both ended under a line of work that said
 * "1 issue". The line now counts no issue for a failure its finished turn got past, and opened it
 * still lists the step, marked "Didn't work"; a failure the Bot stopped at is still counted. Both
 * themes, at a phone's width (the chat column at its narrowest) and a desktop's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/recovered-step-issues-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each page is saved there.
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
const WIDTHS = [390, 1000] as const;
const THEMES = ["light", "dark"] as const;
const ISSUES = /^\d+ issues?$/;
type Turn = "email" | "stopped" | "drafts" | "missing";
const LAST_WORDS: Record<Turn, string> = {
  email: EMAIL_DONE,
  stopped: EMAIL_GAVE_UP,
  drafts: DRAFTS_DONE,
  missing: MISSING_FILE_DONE,
};

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "recovered-step-issues-browser.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // `@/lib/marks` is Vite's `import.meta.glob`, so no brand marks, as in the other browser tests.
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

/** Styled for everything now on the page, as the app's build styles it. */
async function style(page: Page) {
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({ content: await stylesheet(classes) });
  await page.evaluate(() => document.fonts.ready);
}

async function open(
  engine: string,
  theme: (typeof THEMES)[number],
  width: number,
  turn: Turn,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?turn=${turn}`);
  // The Bot's last words are drawn, so every step before them is too.
  await page.getByText(LAST_WORDS[turn]).first().waitFor({ timeout: 15_000 });
  await style(page);
  return page;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  // Styled again for what was drawn since, a line opened.
  await style(page);
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

function overflows(page: Page): Promise<boolean> {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  );
}

describe.skipIf(!asked)("a step the Bot got past in its turn", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of WIDTHS) {
        const name = `${engine}-${theme}-${width}`;

        for (const turn of ["email", "drafts"] as const)
          test(`(${turn}) counts no issue on its line, and opened is still listed as not working, in ${engine}, ${theme}, at ${width}px`, async () => {
            const page = await open(engine, theme, width, turn);
            try {
              await shoot(page, `recovered-${turn}-${name}`);
              await expectSettled(() => page.getByText(ISSUES).count()).toBe(0);
              expect(await overflows(page)).toBe(false);

              // Opened, the step that didn't work is still a row, marked, inside the column.
              const line =
                turn === "email"
                  ? page.getByText(/^Used /).first()
                  : page.getByText(/ran a command and used Google Sheets$/i);
              await line.click();
              const steps = page.getByRole("list", { name: "Tool steps" });
              await steps.waitFor();
              const failed = steps.getByText("Didn't work", { exact: true });
              await expectSettled(() => failed.count()).toBe(1);
              await expectSettled(() => failed.isVisible()).toBe(true);
              await shoot(page, `recovered-${turn}-opened-${name}`);
              const widest = await steps.evaluate(
                (list) => list.scrollWidth - list.clientWidth,
              );
              expect(widest).toBeLessThanOrEqual(1);
              expect(await overflows(page)).toBe(false);
            } finally {
              await page.close();
            }
          }, 60_000);

        // Staging, 16 Dec: "Read 2 files and saved a file", though the first read found no file.
        test(`a read that found no file is not counted as a file read, in ${engine}, ${theme}, at ${width}px`, async () => {
          const page = await open(engine, theme, width, "missing");
          try {
            await shoot(page, `recovered-missing-${name}`);
            const line = page.locator("details.tool-line > summary").first();
            await expectSettled(() => line.textContent()).toMatch(
              /^Read 1 file and saved a file$/,
            );
            await expectSettled(() => page.getByText(ISSUES).count()).toBe(0);
            expect(await overflows(page)).toBe(false);
            await line.click();
            const steps = page.getByRole("list", { name: "Tool steps" });
            await steps.waitFor();
            await expectSettled(() => steps.getByRole("listitem").count()).toBe(
              3,
            );
            await shoot(page, `recovered-missing-opened-${name}`);
            expect(await overflows(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 60_000);

        test(`a step the Bot stopped at is still counted, in ${engine}, ${theme}, at ${width}px`, async () => {
          const page = await open(engine, theme, width, "stopped");
          try {
            await shoot(page, `recovered-stopped-${name}`);
            const issue = page.getByText("1 issue", { exact: true });
            await expectSettled(() => issue.count()).toBe(1);
            await expectSettled(() => issue.isVisible()).toBe(true);
            expect(await overflows(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 60_000);
      }
});
