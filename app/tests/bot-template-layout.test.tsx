import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { botTemplate } from "@openbot/shared/bot-templates";
import type { BunPlugin } from "bun";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Starting a Bot from a template, in a real browser, in light and dark, wide and on a phone: the New
 * Bot sheet with its templates, the sheet with Business Intelligence picked and the form filled in,
 * and the Bot it makes, on its Setup and its Skills.
 *
 * Drawn from bot-template-layout.fixture.tsx, styled by the app's stylesheet: nothing scrolls
 * sideways, the template reads whole inside the sheet, Create Bot stays in view, and the Bot made has
 * the template's name, instructions and skill.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-template-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each screen is saved as <screen>-<engine>-<theme>-<width>.png, and the sheet as it was before
 * templates (no templates offered) as new-bot-before-<engine>-<theme>-<width>.png, to compare.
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
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const BI = botTemplate("business-intelligence");

/** A module standing in for one the bundle would load, by its import path. */
function replace(filter: RegExp, contents: string): BunPlugin {
  // A namespace of its own, so each stand-in loads only for its own path.
  const namespace = `replaced-${filter.source.replace(/\W+/g, "-")}`;
  return {
    name: namespace,
    setup(build) {
      build.onResolve({ filter }, () => ({
        path: filter.source,
        namespace,
      }));
      build.onLoad({ filter: /.*/, namespace }, () => ({
        contents,
        loader: "js",
      }));
    },
  };
}

/** The fixture, as the app's build would bundle it; `before` offers no templates, as before them. */
async function bundle(before: boolean): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "bot-template-layout.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
    plugins: [
      // `@/lib/marks` is Vite's `import.meta.glob`, so no brand marks, as in the other browser tests.
      replace(/^@\/lib\/marks$/, "export const markFor = () => null;"),
      ...(before
        ? [
            replace(
              /^@openbot\/shared\/bot-templates$/,
              "export const BOT_TEMPLATES = []; export const botTemplate = () => undefined;",
            ),
          ]
        : []),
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

const scripts: { now?: string; before?: string } = {};
if (asked) {
  scripts.now = await bundle(false);
  scripts.before = await bundle(true);
}
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, 30_000);

/** Style what is on the page now, as the app's build would have, and let it settle. */
async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

async function open(
  name: "chromium" | "webkit",
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
  script: string,
): Promise<Page> {
  const playwright = await import("playwright-core");
  const engine = playwright[name];
  const browser =
    name === "chromium"
      ? // The CI job installs full Chromium without the headless shell.
        await engine.launch({ channel: "chromium" })
      : await engine.launch();
  browsers.push(browser);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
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
  return page;
}

async function shoot(page: Page, file: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, file) });
}

/** Whether the page scrolls sideways, and whether each of these is whole inside the window. */
function placed(page: Page, selectors: string[]) {
  return page.evaluate((wanted) => {
    const inside = (element: Element | null) => {
      const box = element?.getBoundingClientRect();
      return (
        !!box &&
        box.width > 0 &&
        box.left >= 0 &&
        box.right <= innerWidth &&
        box.top >= 0 &&
        box.bottom <= innerHeight
      );
    };
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      inside: wanted.map((selector) =>
        inside(document.querySelector(selector)),
      ),
    };
  }, selectors);
}

describe.skipIf(!asked)("starting a Bot from a template", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const at = `${engine}-${theme}-${window.width}`;

        test(`the sheet offers Business Intelligence, fills in the form, and makes the Bot with its instructions and skill, in ${engine}, ${theme}, ${window.width}px`, async () => {
          if (!BI || !scripts.now) throw new Error("no template or bundle");
          const page = await open(engine, theme, window, scripts.now);
          const template = page.getByRole("button", {
            name: /^Business Intelligence/,
          });
          await template.waitFor();
          await styled(page);
          const offered = await placed(page, ["[aria-pressed]"]);
          expect(offered).toEqual({ sideways: false, inside: [true] });
          await shoot(page, `new-bot-templates-${at}.png`);

          await template.click();
          await page
            .getByText("Give it the app that holds your data.")
            .waitFor();
          await styled(page);
          expect(await page.getByLabel("Name").inputValue()).toBe(BI.name);
          expect(await page.getByLabel(/^Instructions/).inputValue()).toBe(
            BI.instructions,
          );
          expect(await template.getAttribute("aria-pressed")).toBe("true");
          expect((await placed(page, [])).sideways).toBe(false);
          await shoot(page, `new-bot-picked-${at}.png`);
          // Create Bot is in the footer, in view however long the form runs.
          const create = page.getByRole("button", { name: "Create Bot" });
          expect(await create.isVisible()).toBe(true);

          await create.click();
          // The app goes to the new Bot: its Setup holds the template's name and instructions.
          const instructions = page.getByRole("textbox", {
            name: "What it does",
          });
          await instructions.waitFor({ timeout: 10_000 });
          await styled(page);
          expect(await instructions.inputValue()).toBe(BI.instructions);
          expect(
            await page.getByRole("textbox", { name: "Name" }).inputValue(),
          ).toBe(BI.name);
          expect((await placed(page, [])).sideways).toBe(false);
          await shoot(page, `new-bot-setup-${at}.png`);

          // And its Skills offer the template's skill, switched on.
          await page.evaluate(() =>
            (window as unknown as { openSkills: () => void }).openSkills(),
          );
          await page.getByText("Explain a figure").first().waitFor();
          await styled(page);
          expect((await placed(page, [])).sideways).toBe(false);
          await shoot(page, `new-bot-skills-${at}.png`);
          await page.close();
        }, 90_000);

        test(`the sheet before templates, to compare, in ${engine}, ${theme}, ${window.width}px`, async () => {
          if (!scripts.before) throw new Error("no bundle");
          const page = await open(engine, theme, window, scripts.before);
          await page.getByLabel("Name").waitFor();
          await styled(page);
          expect(
            await page
              .getByRole("button", { name: /^Business Intelligence/ })
              .count(),
          ).toBe(0);
          await shoot(page, `new-bot-before-${at}.png`);
          await page.close();
        }, 90_000);
      }
});
