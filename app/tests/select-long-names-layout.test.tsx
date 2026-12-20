import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A select of long names, closed and open, in a real browser: names as long as a Bot's or a team's
 * may be (80 characters), in words, as one unbroken word, in Japanese and in Cyrillic, in each way
 * the app draws a select (select-long-names-layout.fixture.tsx), wide and on a phone, light and
 * dark.
 *
 * On a phone a select as wide as its words once pushed itself, and the whole form it sat in, past
 * the window; one as wide as the form cut its name off mid-letter with nothing to say so; and its
 * open list cut every long option off at its right edge, under the check mark. Closed, a select
 * stays inside the window and what holds it, and a name too long for it ends in an ellipsis. Open,
 * the list stays inside the window and every option is read whole, wrapping clear of the check mark.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/select-long-names-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each select is saved as select-<shape>[-open]-<engine>-<theme>-<width>.png.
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
const WINDOWS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const THEMES = ["light", "dark"] as const;
const SHAPES = ["fit", "full", "row", "labelled"] as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "select-long-names-layout.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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
let css: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  // The select's classes, its popup's included, read from source: the popup is drawn only once open.
  const sources = [
    readFileSync(join(APP, "src", "components", "ui", "select.tsx"), "utf8"),
    readFileSync(
      join(import.meta.dir, "select-long-names-layout.fixture.tsx"),
      "utf8",
    ),
  ];
  css = await stylesheet([
    ...new Set(sources.flatMap((source) => source.split(/[\s"'`{}]+/))),
  ]);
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
  shape: string,
  engine: string,
  theme: string,
  window: { width: number; height: number },
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme as "light" | "dark",
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/select.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/select.js"></script></body></html>`,
      });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?shape=${shape}`);
  await page.addStyleTag({ content: css });
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("combobox", { name: "Bot" }).waitFor();
  await still(page);
  return page;
}

/** What a person would see wrong with the select, closed, or open when its list is drawn. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const box = (selector: string) =>
      document.querySelector(selector)?.getBoundingClientRect();
    const trigger = box("[data-slot=select-trigger]");
    const frame = box("#frame");
    const value = document.querySelector(
      "[data-slot=select-value]",
    ) as HTMLElement | null;
    const problems: string[] = [];
    if (!trigger || !frame || !value) return ["no select"];
    if (trigger.left < -0.5 || trigger.right > innerWidth + 0.5)
      problems.push("the select runs past the window");
    // The frame's padding is 16px: the select stays inside the column it was put in.
    if (trigger.right > frame.right - 16 + 0.5)
      problems.push("the select runs past what holds it");
    if (value.getBoundingClientRect().right > trigger.right + 0.5)
      problems.push("the name runs past the select");
    // An ellipsis is drawn only at the end of a line of text: a flex row clips with none.
    const style = getComputedStyle(value);
    if (
      value.scrollWidth > value.clientWidth + 1 &&
      (style.textOverflow !== "ellipsis" || style.display.includes("flex"))
    )
      problems.push("the name is cut off with no ellipsis");
    // A label drawn before the name keeps its gap from it.
    const label = value.firstElementChild;
    const after = label?.nextSibling;
    if (label && after) {
      const words = document.createRange();
      words.selectNodeContents(after);
      const gap =
        words.getBoundingClientRect().left -
        label.getBoundingClientRect().right;
      if (gap < 4) problems.push(`the label runs into the name (${gap}px)`);
    }
    if (
      document.documentElement.scrollWidth > innerWidth ||
      document.body.scrollWidth > innerWidth
    )
      problems.push("the page scrolls sideways");
    const popup = box("[data-slot=select-content]");
    if (popup && (popup.left < -0.5 || popup.right > innerWidth + 0.5))
      problems.push("the list runs past the window");
    for (const option of document.querySelectorAll("[role=option]")) {
      const name = option.textContent?.trim() ?? "";
      // The option and its words, before the check mark.
      const words = [option, option.firstElementChild ?? option];
      if (words.some((one) => one.scrollWidth > one.clientWidth + 1))
        problems.push(`option cut off: ${name}`);
      const check = option
        .querySelector("svg")
        ?.closest("span")
        ?.getBoundingClientRect();
      // The option's words: its first part, before the check mark.
      const text = document.createRange();
      text.selectNodeContents(option.firstElementChild ?? option);
      const drawn = [...text.getClientRects()].filter(
        (rect) => rect.width > 0 && rect.height > 0,
      );
      const right = Math.max(...drawn.map((rect) => rect.right));
      if (check && check.width > 0 && right > check.left + 0.5)
        problems.push(`option under the check mark: ${name}`);
    }
    return problems;
  });
}

describe.skipIf(!asked)("a select of long names", () => {
  for (const shape of SHAPES)
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of WINDOWS)
          test(`${shape} in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(shape, engine, theme, window);
            try {
              const shot = async (state: string) => {
                if (!shots) return;
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `select-${shape}${state}-${engine}-${theme}-${window.width}.png`,
                  ),
                });
              };
              await shot("");
              const closed = await measured(page);
              await page.getByRole("combobox", { name: "Bot" }).click();
              await page.getByRole("listbox").waitFor();
              await still(page);
              await shot("-open");
              const opened = await measured(page);
              expect({ closed, opened }).toEqual({ closed: [], opened: [] });
            } finally {
              await page.close();
            }
          }, 60_000);
});
