import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * Admin, Computers' VMs left behind in Azure, in a real browser: each row keeps a long VM name, a
 * long provider reason and its Copy inside the row at a desktop app's width and a phone's, and
 * nothing scrolls sideways. windows-left-behind-admin.test.tsx holds the behaviour.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/windows-left-behind-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each page is saved as left-behind-<creation>-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const named = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());
const engines = named.filter(
  (engine) => engine === "chromium" || engine === "webkit",
) as ("chromium" | "webkit")[];
// A name this test doesn't know would run nothing and pass: say so instead.
if (asked && (engines.length === 0 || engines.length !== named.length))
  throw new Error(
    `OPENBOT_APP_ENGINES names an engine this test doesn't know (chromium, webkit): ${named.join(",")}`,
  );

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDTHS = [1000, 390];
const ROWS = [
  "openbot-win-3f9c2a71",
  "openbot-win-81d07e4b",
  "openbot-win-0a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b",
];

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "windows-left-behind-layout.fixture.tsx"),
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
  await page.evaluate(() => document.fonts.ready);
}

/** The fixture, `width` wide, where OpenBot can still manage Windows computers or can't anymore. */
async function open(
  engine: string,
  theme: "light" | "dark",
  width: number,
  creation: "available" | "unavailable",
  errors: Error[],
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 760 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  // An uncaught error, and one logged as an error: the page's fixed clock runs timers itself and logs one that throws.
  page.on("pageerror", (error) => errors.push(error));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(new Error(message.text()));
  });
  // The fixture's times are counted back from the page's fixed clock, so "Last tried" says the same on every run.
  await page.clock.setFixedTime(new Date("2026-12-28T12:00:00.000Z"));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/left-behind.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // The fixture answers the API itself; anything that reaches the network has nowhere to go.
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/left-behind.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?creation=${creation}&theme=${theme}`);
  return page;
}

/**
 * Whether everything in `box` sits inside it, and nothing on the page scrolls sideways. The VM's name (the row's
 * title) and each line count, and a line's own text must not run past its box either, as a long address with no
 * space to break at would.
 */
function fits(box: Locator) {
  return box.evaluate((element) => {
    const outer = element.getBoundingClientRect();
    const inside = [
      ...element.querySelectorAll(
        "[data-slot='item-title'], [data-slot='item-description'], p, span, button, a",
      ),
    ].every((child) => {
      const inner = child.getBoundingClientRect();
      return (
        inner.width === 0 ||
        (inner.left >= outer.left - 0.5 &&
          inner.right <= outer.right + 0.5 &&
          (child.clientWidth === 0 ||
            child.scrollWidth <= child.clientWidth + 1))
      );
    });
    return {
      inside,
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

describe.skipIf(!asked)("the VMs left behind, on an admin's Computers", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const width of WIDTHS)
        for (const creation of ["available", "unavailable"] as const) {
          const name = `${creation}-${engine}-${theme}-${width}`;
          test(`each row stays inside itself where creation is ${creation}, in ${engine}-${theme}-${width}`, async () => {
            const errors: Error[] = [];
            const page = await open(engine, theme, width, creation, errors);
            try {
              const rows = ROWS.map((vm) => page.locator(`[data-vm="${vm}"]`));
              await rows[0]?.waitFor({ timeout: 15_000 });
              await page
                .getByRole("button", { name: "Show more VMs left behind" })
                .waitFor({ timeout: 15_000 });
              // The intro words what OpenBot does next once the machines read answers: shoot it worded.
              await page
                .locator(
                  `[data-retry="${creation === "available" ? "keeps-checking" : "never"}"]`,
                )
                .waitFor({ timeout: 15_000 });
              await style(page);
              // The rows' colors ease in from before the stylesheet landed: shoot them settled (one cancelled on the way counts as done).
              await page.evaluate(() =>
                Promise.allSettled(
                  document
                    .getAnimations()
                    .map((animation) => animation.finished),
                ),
              );
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(shots, `left-behind-${name}.png`),
                  fullPage: true,
                });
              }
              for (const row of rows)
                expect(await fits(row)).toEqual({
                  inside: true,
                  sideways: false,
                });
              // An error on the page fails it, even one thrown after the rows drew.
              expect(errors.map(String)).toEqual([]);
            } finally {
              await page.close();
            }
          }, 90_000);
        }
});
