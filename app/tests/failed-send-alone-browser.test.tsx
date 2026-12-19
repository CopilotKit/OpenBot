import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { DECK_FILE, DECK_MISSING } from "./failed-send-folds.data";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A file a Bot tried to send that never arrived, with no other work beside it, in a real browser.
 *
 * FOUND IN A STAGING RUN (task PX-18). The Bot said its deck was built, asked to send it from a path
 * that held nothing, was told so, and sent it from the right folder two seconds later. With its words
 * just before it, the miss had no work to fold into (failed-send-browser.test.tsx covers the miss
 * beside work), so it stood as a red "Didn't send a file · There's no file at work/Board update
 * U18.pptx in the workspace. Nothing was sent." right above the deck's card, and the person read it
 * as something having gone wrong. Made good, it is now the same quiet folded line any run of work is,
 * opening to the miss and its reason; with no file after it, it is still said plainly. Both themes,
 * at a phone's width (the chat column at its narrowest) and a desktop's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/failed-send-alone-browser.test.tsx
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
const FILE_READ = /^\/api\/v2\/organizations\/[^/]+\/attachments\/([^/]+)$/;
const DECK = `File from the Bot: ${DECK_FILE.name}`;
const NOT_SENT = "Didn't send a file";
const TRIED = "Tried to send a file";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "failed-send-alone-browser.fixture.tsx"),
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
  state: "mended" | "failed",
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 1100 },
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
    // The deck is there, as the server answers a stored attachment.
    if (FILE_READ.exec(path)?.[1] === DECK_FILE.attachmentId)
      return route.fulfill({
        status: 200,
        headers: { "content-type": DECK_FILE.mimeType },
        body: "",
      });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/${state === "failed" ? "?state=failed" : ""}`);
  // The Bot's last words are drawn, so every step before them is too.
  await page
    .getByText(state === "failed" ? "I couldn't send the deck." : "Done.", {
      exact: false,
    })
    .first()
    .waitFor({ timeout: 15_000 });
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

describe.skipIf(!asked)(
  "a file a Bot tried to send with no work beside it",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const width of WIDTHS) {
          const name = `${engine}-${theme}-${width}`;

          test(`made good a moment later, is a quiet folded line above the file, never a failure, in ${engine}, ${theme}, at ${width}px`, async () => {
            const page = await open(engine, theme, width, "mended");
            try {
              await shoot(page, `failed-send-alone-mended-${name}`);
              // The deck the person asked for, in view, once.
              const deck = page.getByRole("figure", { name: DECK });
              await expectSettled(() => deck.count()).toBe(1);
              await expectSettled(() => deck.isVisible()).toBe(true);
              // Nothing on the page says it went wrong.
              await expectSettled(() => page.getByText(NOT_SENT).count()).toBe(
                0,
              );
              await expectSettled(() =>
                page.getByText(DECK_MISSING).count(),
              ).toBe(0);
              // The miss is one folded line between the Bot's words and the deck.
              const line = page.getByText(TRIED, { exact: true });
              await expectSettled(() => line.count()).toBe(1);
              await expectSettled(() => line.isVisible()).toBe(true);
              const words = (await page.locator("body").innerText()).replace(
                /\s+/g,
                " ",
              );
              // WebKit leaves out of the page's words a count squeezed to nothing at a phone's width.
              expect(words).toMatch(
                new RegExp(
                  `as a Google Slides deck\\. ${TRIED}( 1 issue)? ${DECK_FILE.name}`,
                ),
              );
              expect(await overflows(page)).toBe(false);

              // Opened, it says what was tried and why nothing arrived, inside the column.
              await line.click();
              const steps = page.getByRole("list", { name: "Tool steps" });
              await steps.waitFor();
              await expectSettled(() =>
                steps.getByText("Send a file").count(),
              ).toBe(1);
              await expectSettled(() =>
                steps.getByText(DECK_MISSING).isVisible(),
              ).toBe(true);
              await shoot(page, `failed-send-alone-opened-${name}`);
              const widest = await steps.evaluate(
                (list) => list.scrollWidth - list.clientWidth,
              );
              expect(widest).toBeLessThanOrEqual(1);
              expect(await overflows(page)).toBe(false);
            } finally {
              await page.close();
            }
          }, 60_000);

          test(`with no file after it, is said plainly, in ${engine}, ${theme}, at ${width}px`, async () => {
            const page = await open(engine, theme, width, "failed");
            try {
              await shoot(page, `failed-send-alone-failed-${name}`);
              const line = page.getByText(NOT_SENT, { exact: true });
              await expectSettled(() => line.count()).toBe(1);
              await expectSettled(() => line.isVisible()).toBe(true);
              await expectSettled(() =>
                page.getByText(DECK_MISSING).isVisible(),
              ).toBe(true);
              await expectSettled(() => page.getByText(TRIED).count()).toBe(0);
              await expectSettled(() =>
                page.getByRole("figure", { name: DECK }).count(),
              ).toBe(0);
              expect(await overflows(page)).toBe(false);
            } finally {
              await page.close();
            }
          }, 60_000);
        }
  },
);
