import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * The Routines page with no routines, for a person whose Bot watches for them, in a real browser,
 * in light and dark, wide and on a phone: the welcome and its examples first, the Proactivity
 * section pointing to the Bot's tab under them, inside the column, nothing pushed sideways. The
 * box's example names one of the person's two Bots, and a sentence that can't be read says which Bot
 * couldn't. Drawn from routines-welcome-layout.fixture.tsx, styled by the app's stylesheet.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/routines-welcome-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as routines-welcome-<engine>-<theme>-<width>.png, and the
 * line as routines-welcome-unread-<engine>-<theme>-<width>.png.
 * OPENBOT_APP_BEFORE=1 takes the pictures alone, for a checkout from before the fix.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const before = process.env.OPENBOT_APP_BEFORE === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";
const THEMES = ["light", "dark"] as const;
const WINDOWS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "routines-welcome-layout.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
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
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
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

/** Every class on the page now, once each. */
async function classes(page: Page): Promise<string[]> {
  const found = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  return [...new Set(found)];
}

let script: string;
if (asked) script = await bundle();
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

async function open(
  name: "chromium" | "webkit",
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
): Promise<Page> {
  const playwright = await import("playwright-core");
  const browser =
    name === "chromium"
      ? // The CI job installs full Chromium without the headless shell.
        await playwright.chromium.launch({ channel: "chromium" })
      : await playwright.webkit.launch();
  browsers.push(browser);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  await page.clock.setFixedTime(DRAWN_AT);
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  await page.getByText("Atlas's proactivity").waitFor();
  await page.addStyleTag({ content: await stylesheet(await classes(page)) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

describe.skipIf(!asked)(
  "Routines with no routines, and a Bot that watches",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of WINDOWS) {
          test(`welcomes the first routine above Proactivity, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `routines-welcome-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
            }
            const sideways = await page.evaluate(
              () =>
                document.documentElement.scrollWidth > innerWidth ||
                document.body.scrollWidth > innerWidth,
            );
            expect(sideways).toBe(false);
            if (before) return page.close();
            await page
              .getByRole("heading", {
                name: "Give your Bots some work",
                level: 1,
              })
              .waitFor();
            const example = page.getByRole("button", {
              name: "Every weekday at 9, send me yesterday's new leads",
            });
            // The empty box's example names one of the person's own Bots with @.
            const sentence = await page
              .locator('[data-slot="composer-input"] [aria-hidden="true"]')
              .allTextContents();
            expect(sentence.join("").trim()).toMatch(/^@(Atlas|Scout) /);
            const pointer = page.getByRole("link", {
              name: /Atlas's proactivity/,
            });
            await expectSettled(() => pointer.getAttribute("href")).toBe(
              "/bots/atlas/proactivity",
            );
            // The welcome first, then the section that points to the Bot's tab.
            const exampleBox = await example.boundingBox();
            const pointerBox = await pointer.boundingBox();
            expect(
              exampleBox && pointerBox && exampleBox.y < pointerBox.y,
            ).toBe(true);
            await page.close();
          }, 60_000);

          test(`says which Bot couldn't read a sentence, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window);
            await page.getByRole("textbox", { name: "Message" }).click();
            await page.keyboard.type("hello there");
            await page.getByRole("button", { name: "Send message" }).click();
            // OpenBot sends the sentence to Scout, so the line is Scout's and has to say so.
            const line = page.getByRole("status").filter({
              hasText: before ? /couldn't read/i : "Scout",
            });
            await line.waitFor();
            // The stylesheet was built for the classes on the page as it opened; the line brings
            // its own (the orb's size among them).
            await page.addStyleTag({
              content: await stylesheet(await classes(page)),
            });
            await still(page);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `routines-welcome-unread-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
            }
            const sideways = await page.evaluate(
              () =>
                document.documentElement.scrollWidth > innerWidth ||
                document.body.scrollWidth > innerWidth,
            );
            expect(sideways).toBe(false);
            if (before) return page.close();
            await line.getByText("Scout", { exact: true }).waitFor();
            await expectSettled(() =>
              line.getByText("Atlas", { exact: true }).count(),
            ).toBe(0);
            await page.close();
          }, 60_000);
        }
  },
);
