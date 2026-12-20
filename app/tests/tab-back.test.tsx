import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A screen opened from a tab goes back to that tab, by its in-page Back and by the browser's.
 *
 * FOUND IN THE PROACTIVITY 2 END-TO-END RUN: a Bot's Settings tab holds Skills, Setup and the rest
 * (decision 10), and their Back went to the Bot's Overview, the one tab their Back named, whatever
 * tab they were opened from. The Chief of Staff's Settings, which every one of its tabs opens, went
 * back to Chat. Back now goes to the tab the person came from, as the browser's Back does.
 *
 * In a real browser, through the app's own route files (tab-back.fixture.tsx) under a browser-history
 * router that the history trail follows, as the app's is:
 *
 * - A Bot's Settings tab, then Setup, then Back: the Settings tab, selected, at its own address;
 *   back through the history, so Forward is Setup again; and the browser's Back does the same.
 * - Setup opened fresh from a link, then Back: the Settings tab, the tab Setup belongs to.
 * - The Chief of Staff's Tasks, then its Settings, then Back: Tasks. From Made: Made.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/tab-back.test.tsx
 *
 * Chromium unless OPENBOT_APP_ENGINES names WebKit too, as CI's WebKit job has it. With
 * OPENBOT_APP_SHOTS=<dir> it saves the Bot's Settings tab after Back, light and dark, at 1440 and
 * 390, as tab-back-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "tab-back.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // A Bot's Setup names its model's maker by its mark.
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

let script: string;
const engines: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    engines,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of engines) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Look = {
  theme?: "light" | "dark";
  width?: number;
};

/** A new window, its own history and session storage, opening `path`. */
async function open(
  browser: Browser,
  path: string,
  { theme = "light", width = 1440 }: Look = {},
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/tab-back.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    // Every other address is the app's page, as the app's server answers a route it draws.
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/tab-back.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

/** One tab of the page's tabs, by the tabs' name and its own. */
const tab = (page: Page, tabs: string, name: string) =>
  page
    .getByRole("navigation", { name: tabs })
    .getByRole("tab", { name, exact: true });

/** Waits for the tab to be the one selected, and answers where the window is. */
async function selected(page: Page, tabs: string, name: string) {
  await said(
    page,
    tab(page, tabs, name).and(page.locator('[aria-selected="true"]')).waitFor(),
  );
  return new URL(page.url()).pathname;
}

/** Waits for the screen titled `title`, and answers where the window is. */
async function on(page: Page, title: string) {
  await said(
    page,
    page.getByRole("heading", { level: 1, name: title }).waitFor(),
  );
  return new URL(page.url()).pathname;
}

/** What the page drew instead, said when a wait fails, to say why. */
async function said(page: Page, waiting: Promise<void>) {
  await waiting.catch(async (error) => {
    console.error(
      new URL(page.url()).pathname,
      await page.evaluate(() => document.body.innerText),
    );
    throw error;
  });
}

/** The in-page Back at the top of a screen, named by where it goes. */
const back = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).click();

const BOT_TABS = "Bot pages";

/** The page as the app draws it, saved when shots are asked for. */
async function shoot(page: Page, name: string) {
  if (!shots) return;
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `tab-back-${name}.png`) });
}

describe.skipIf(!asked)("a screen opened from a tab goes back to it", () => {
  for (const name of selectedEngines(process.env.OPENBOT_APP_ENGINES)) {
    const browser = () => {
      const found = engines.find(([engine]) => engine === name)?.[1];
      if (!found) throw new Error(`no ${name}`);
      return found;
    };

    test(`a Bot's Settings tab, Setup, then Back: the Settings tab, in ${name}`, async () => {
      const page = await open(browser(), "/bots/research");
      try {
        expect(await selected(page, BOT_TABS, "Overview")).toBe(
          "/bots/research",
        );
        await tab(page, BOT_TABS, "Settings").click();
        await selected(page, BOT_TABS, "Settings");
        await page.getByRole("link", { name: /^Setup/ }).click();
        expect(await on(page, "Setup")).toBe("/bots/research/setup");

        // The in-page Back.
        await back(page, "Research Bot");
        expect(await selected(page, BOT_TABS, "Settings")).toBe(
          "/bots/research/settings",
        );
        // Back through the history: Forward is Setup again.
        await page.goForward();
        expect(await on(page, "Setup")).toBe("/bots/research/setup");

        // The browser's Back.
        await page.goBack();
        expect(await selected(page, BOT_TABS, "Settings")).toBe(
          "/bots/research/settings",
        );
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`Setup opened fresh from a link, then Back: the Settings tab, in ${name}`, async () => {
      const page = await open(browser(), "/bots/research/setup");
      try {
        await on(page, "Setup");
        await back(page, "Research Bot");
        expect(await selected(page, BOT_TABS, "Settings")).toBe(
          "/bots/research/settings",
        );
      } finally {
        await page.context().close();
      }
    }, 60_000);

    /*
     * The Chief of Staff's page is its conversation; All tasks is a page of its own with Settings in
     * its header (Made has none). Its Settings' Back goes back to All tasks, as a tab's did.
     */
    test(`the Chief of Staff's All tasks, its Settings, then Back: All tasks, in ${name}`, async () => {
      const address = "/chief-of-staff/tasks";
      const page = await open(browser(), address);
      try {
        expect(await on(page, "All tasks")).toBe(address);
        await page
          .getByRole("button", { name: "Chief of Staff settings" })
          .click();
        expect(await on(page, "Chief of Staff settings")).toBe(
          "/chief-of-staff/settings",
        );

        await back(page, "Chief of Staff");
        expect(await on(page, "All tasks")).toBe(address);

        // The browser's Back, from Settings opened again.
        await page.goForward();
        await on(page, "Chief of Staff settings");
        await page.goBack();
        expect(await on(page, "All tasks")).toBe(address);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    if (shots)
      for (const theme of ["light", "dark"] as const)
        for (const width of [1440, 390])
          test(`the Settings tab after Back, ${theme} at ${width}, in ${name}`, async () => {
            const page = await open(browser(), "/bots/research/settings", {
              theme,
              width,
            });
            try {
              await selected(page, BOT_TABS, "Settings");
              await page.getByRole("link", { name: /^Setup/ }).click();
              await on(page, "Setup");
              await back(page, "Research Bot");
              await selected(page, BOT_TABS, "Settings");
              await shoot(page, `${name}-${theme}-${width}`);
            } finally {
              await page.context().close();
            }
          }, 60_000);
  }
});
