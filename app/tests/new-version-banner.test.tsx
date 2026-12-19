import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page, Route } from "playwright-core";
import { compile } from "tailwindcss";
import { selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A page left open across a release says a new version of OpenBot is out, with Reload, and a page
 * on the build the OpenBot serves says nothing.
 *
 * FOUND ON OPENBOT CLOUD. A window open since before 1.2.15 drew a morning brief as raw JSON: it was
 * still running the page it had loaded, which the OpenBot keeps serving for a year but which misses
 * every fix since. Nothing told the person a reload would bring the new one.
 *
 * In a real browser, with the real bars as the frame mounts them (`UpdateBanner`), bundled from
 * new-version-banner.fixture.tsx. The test's server is an OpenBot across releases: `/` names the
 * build it serves now by its entry script, as an OpenBot's `index.html` does, and each build's
 * script is served under its own path. A release is the server naming a new build. The page's clock
 * is Playwright's, so "back after a minute" and "five minutes later" take no time.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/new-version-banner.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, the engine OpenBot
 * Desktop's Mac window and Safari draw with, as CI runs it. With OPENBOT_APP_SHOTS=<dir> the bar is
 * saved as new-version-banner-<engine>-<theme>.png, beside OpenBot Desktop's update bar as
 * desktop-update-banner-<engine>-<theme>.png, to compare.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = [...selectedEngines(process.env.OPENBOT_APP_ENGINES)];

const APP = join(import.meta.dir, "..");
const ORIGIN = "https://openbot.test";
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

/** How often a page in view asks which build is served (`SERVED_PAGE_CHECK_MS`). */
const CHECK_MS = 5 * 60_000;

/** The bar's landmark, by its accessible name. */
const NEW_VERSION = { name: "New version of OpenBot" } as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "new-version-banner.fixture.tsx")],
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

let script: string;
const browsers = new Map<string, Browser>();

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

/** One OpenBot across releases: the build it serves now, and how often the page was loaded. */
type Server = { build: number; loads: number };

function html(build: number, theme: Theme): string {
  return `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"><script type="module" src="/assets/index-build${build}.js"></script></head><body><div id="root"></div></body></html>`;
}

function answer(route: Route, state: Server, theme: Theme) {
  const request = route.request();
  const where = new URL(request.url()).pathname;
  if (/^\/assets\/index-build\d+\.js$/.test(where))
    return route.fulfill({ contentType: "text/javascript", body: script });
  if (where === "/" || where === "/index.html") {
    if (request.isNavigationRequest()) state.loads += 1;
    // As the OpenBot sends its page: read again on every load.
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      headers: { "cache-control": "no-cache" },
      body: html(state.build, theme),
    });
  }
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  const font = join(inter, where.split("/").pop() ?? "");
  if (where.startsWith("/files/") && existsSync(font))
    return route.fulfill({ path: font });
  return route.fulfill({
    status: 404,
    contentType: "application/problem+json",
    body: JSON.stringify({ status: 404, detail: "Not found." }),
  });
}

/**
 * OpenBot Desktop's window, as far as these bars ask it: `update_offer`, offering `version` when
 * given and nothing otherwise.
 */
function desktopWindow(offered: string | null) {
  Object.assign(window, {
    __TAURI_INTERNALS__: {
      transformCallback: () => 1,
      invoke: async (command: string) => {
        if (command === "plugin:openbot-desktop|update_offer")
          return {
            version: offered,
            current: "1.2.17",
            installing: null,
            updatesItself: true,
            ready: null,
          };
        throw `command ${command} not found`;
      },
    },
  });
}

async function open(
  engine: string,
  state: Server,
  options: { theme?: Theme; desktop?: string | null } = {},
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const theme = options.theme ?? "light";
  const page = await browser.newPage({
    viewport: { width: 630, height: 240 },
    colorScheme: theme,
    reducedMotion: "reduce",
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  // The page's clock, so a minute away and five minutes shown pass at once.
  await page.clock.install();
  if (options.desktop !== undefined)
    await page.addInitScript(desktopWindow, options.desktop);
  await page.route(`${ORIGIN}/**`, (route) => answer(route, state, theme));
  await page.goto(`${ORIGIN}/`);
  await page.locator("[data-below]").waitFor();
  return page;
}

/** How many answers the bar's question about the served page has had. */
function answers(page: Page): Promise<number> {
  return page.evaluate(() =>
    (
      window as unknown as { __servedPageAsked: () => number }
    ).__servedPageAsked(),
  );
}

/** Wait until the bar's question has been answered more than `after` times. */
async function answered(page: Page, after: number) {
  await page.waitForFunction(
    (count) =>
      (
        window as unknown as { __servedPageAsked: () => number }
      ).__servedPageAsked() > count,
    after,
  );
}

/** How long after a newer page is first served it is asked again (`NEW_VERSION_CONFIRM_MS`). */
const CONFIRM_MS = 30_000;

/** The confirming ask: half a minute on, and its answer in. */
async function confirmed(page: Page) {
  const before = await answers(page);
  await page.clock.fastForward(CONFIRM_MS);
  await answered(page, before);
}

/** Back after a minute away, and the answer to the ask that brings in. */
async function backAndAnswered(page: Page) {
  const before = await answers(page);
  await backAfter(page, 61_000);
  await answered(page, before);
}

/** The person comes back to the window after `ms`: it is focused again. */
async function backAfter(page: Page, ms: number) {
  await page.clock.fastForward(ms);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

/** Style the page for every class it draws now, and save it. */
async function shoot(page: Page, file: string) {
  if (!shots) return;
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  // The buttons' colour transitions run from the browser's own button look once the styles land.
  await page.evaluate(() =>
    Promise.all(
      document.getAnimations().map((animation) => animation.finished),
    ),
  );
  mkdirSync(shots, { recursive: true });
  const below = await page
    .locator("[data-below]")
    .evaluate((element) => element.getBoundingClientRect().bottom);
  await page.screenshot({
    path: join(shots, file),
    clip: { x: 0, y: 0, width: 630, height: Math.ceil(below) + 8 },
  });
}

describe.skipIf(!asked)("the new-version bar", () => {
  for (const engine of engines) {
    test(`a page on the build the OpenBot serves says nothing, in ${engine}`, async () => {
      const state: Server = { build: 1, loads: 0 };
      const page = await open(engine, state);
      try {
        await answered(page, 0);
        // And again when the person comes back, still the same build.
        const before = await answers(page);
        await backAfter(page, 61_000);
        await answered(page, before);
        await expectSettled(() =>
          page.getByRole("complementary", NEW_VERSION).count(),
        ).toBe(0);
      } finally {
        await page.close();
      }
    }, 30_000);

    test(`after a release, a page left open shows the bar when the person comes back, and Reload loads the new build, in ${engine}`, async () => {
      const state: Server = { build: 1, loads: 0 };
      const page = await open(engine, state);
      try {
        await answered(page, 0);
        await expectSettled(() =>
          page.getByRole("complementary", NEW_VERSION).count(),
        ).toBe(0);
        // A release while the tab stays open. Within the minute it isn't asked again.
        state.build = 2;
        await backAndAnswered(page);
        const bar = page.getByRole("complementary", NEW_VERSION);
        // Not on the first answer naming it: a release rolling out serves both pages.
        await expectSettled(() => bar.count()).toBe(0);
        await confirmed(page);
        await bar.waitFor();
        // It never loads the page by itself.
        expect(state.loads).toBe(1);
        await bar.getByRole("button", { name: "Reload" }).click();
        await page.waitForFunction(
          () =>
            document
              .querySelector('script[type="module"][src]')
              ?.getAttribute("src") === "/assets/index-build2.js",
        );
        await page.locator("[data-below]").waitFor();
        expect(state.loads).toBe(2);
        await answered(page, 0);
        await expectSettled(() =>
          page.getByRole("complementary", NEW_VERSION).count(),
        ).toBe(0);
      } finally {
        await page.close();
      }
    }, 30_000);

    test(`a release finds a tab left in view within five minutes, in ${engine}`, async () => {
      const state: Server = { build: 1, loads: 0 };
      const page = await open(engine, state);
      try {
        await answered(page, 0);
        state.build = 2;
        const before = await answers(page);
        await page.clock.fastForward(CHECK_MS);
        await answered(page, before);
        await confirmed(page);
        await page.getByRole("complementary", NEW_VERSION).waitFor();
      } finally {
        await page.close();
      }
    }, 30_000);

    test(`while a release rolls out, the old page and the new served in turn, no bar shows until the new one holds, in ${engine}`, async () => {
      const state: Server = { build: 1, loads: 0 };
      const page = await open(engine, state);
      try {
        await answered(page, 0);
        const bar = page.getByRole("complementary", NEW_VERSION);
        // A new server answers, then an old one, then a new one again.
        state.build = 2;
        await backAndAnswered(page);
        state.build = 1;
        await confirmed(page);
        await expectSettled(() => bar.count()).toBe(0);
        state.build = 2;
        await backAndAnswered(page);
        await expectSettled(() => bar.count()).toBe(0);
        // The rollout done: the new page on the next ask too.
        await confirmed(page);
        await bar.waitFor();
        expect(state.loads).toBe(1);
      } finally {
        await page.close();
      }
    }, 30_000);

    test(`closed, the bar stays closed through reloads until a newer build, in ${engine}`, async () => {
      const state: Server = { build: 1, loads: 0 };
      const page = await open(engine, state);
      try {
        await answered(page, 0);
        state.build = 2;
        await backAndAnswered(page);
        await confirmed(page);
        const bar = page.getByRole("complementary", NEW_VERSION);
        await bar.waitFor();
        await bar.getByRole("button", { name: "Dismiss" }).click();
        await bar.waitFor({ state: "detached" });
        // The same build again, after a minute away: still closed.
        const before = await answers(page);
        await backAfter(page, 61_000);
        await answered(page, before);
        await expectSettled(() => bar.count()).toBe(0);
        // Another release: the bar is back.
        state.build = 3;
        await backAndAnswered(page);
        await confirmed(page);
        await bar.waitFor();
        expect(state.loads).toBe(1);
      } finally {
        await page.close();
      }
    }, 30_000);

    test(`in OpenBot Desktop with an update of its own, only Desktop's bar shows, in ${engine}`, async () => {
      const state: Server = { build: 1, loads: 0 };
      const page = await open(engine, state, { desktop: "1.2.18" });
      try {
        state.build = 2;
        await backAfter(page, 61_000);
        await page
          .getByRole("complementary", { name: "OpenBot update" })
          .waitFor();
        await page
          .getByRole("button", { name: "Update and restart" })
          .waitFor();
        // The page is older than the served one too, and Update and restart brings both: one bar.
        await expectSettled(() =>
          page.getByRole("complementary", NEW_VERSION).count(),
        ).toBe(0);
        await expectSettled(() => page.getByRole("complementary").count()).toBe(
          1,
        );
      } finally {
        await page.close();
      }
    }, 30_000);

    test(`in OpenBot Desktop with no update of its own, the page's bar shows, in ${engine}`, async () => {
      const state: Server = { build: 1, loads: 0 };
      const page = await open(engine, state, { desktop: null });
      try {
        await answered(page, 0);
        state.build = 2;
        await backAndAnswered(page);
        await confirmed(page);
        await page.getByRole("complementary", NEW_VERSION).waitFor();
        await expectSettled(() => page.getByRole("complementary").count()).toBe(
          1,
        );
      } finally {
        await page.close();
      }
    }, 30_000);

    for (const theme of THEMES)
      test.skipIf(!shots)(
        `screenshots beside Desktop's update bar, in ${engine}, ${theme}`,
        async () => {
          const ours = await open(engine, { build: 1, loads: 0 }, { theme });
          try {
            await answered(ours, 0);
            // Loaded from build 1; the OpenBot now serves build 2.
            await ours.route(`${ORIGIN}/**`, (route) =>
              answer(route, { build: 2, loads: 0 }, theme),
            );
            await backAndAnswered(ours);
            await confirmed(ours);
            await ours.getByRole("complementary", NEW_VERSION).waitFor();
            await shoot(ours, `new-version-banner-${engine}-${theme}.png`);
          } finally {
            await ours.close();
          }
          const desktop = await open(
            engine,
            { build: 1, loads: 0 },
            { theme, desktop: "1.2.18" },
          );
          try {
            await desktop
              .getByRole("complementary", { name: "OpenBot update" })
              .waitFor();
            await shoot(
              desktop,
              `desktop-update-banner-${engine}-${theme}.png`,
            );
          } finally {
            await desktop.close();
          }
        },
        60_000,
      );
  }
});
