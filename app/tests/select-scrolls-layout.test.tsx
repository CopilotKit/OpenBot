import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
} from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A select whose options don't all fit under it scrolls to every option, by its scroll arrow, by
 * the wheel or trackpad, and by the keyboard.
 *
 * Seen by Sam on 2026-11-19, zoomed in: the Bot page's Notifications select (Everything, Only when
 * it needs me, Nothing) showed a scroll-down arrow that didn't scroll, so Nothing couldn't be
 * reached. Base UI scrolls a select's `List` once one is drawn, by its arrows and its own scroll
 * handling, but the popup held the height cap and the overflow, so the list never overflowed and
 * the popup cut it off.
 *
 * Rendered in a real Chromium, because what is cut and what scrolls is the browser's layout to
 * decide. The select is the real primitive with the app's stylesheet.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/select-scrolls-layout.test.tsx
 *
 * Chromium, and Chromium under each skin. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit for the
 * arrow and the keyboard, as CI's WebKit job has it; without it WebKit is not asked for, so a run
 * on a machine that installed only Chromium doesn't fail to launch it.
 *
 * With OPENBOT_APP_SHOTS=<dir> each open select is saved as select-scrolls-arrow-<case>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
// CI's cross-browser list runs this file once per engine (browser-engines.ts): the Chromium cases
// run where Chromium is selected, the WebKit ones where WebKit is, so none runs twice.
const engines = asked
  ? selectedEngines(process.env.OPENBOT_APP_ENGINES)
  : new Set<string>();
const chromiumAsked = engines.has("chromium");
const webkitAsked = engines.has("webkit");
const inChromium = test.skipIf(!chromiumAsked);
// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
/**
 * Room under the control, in CSS pixels, in a window `HEIGHT` tall: neither under nor over the
 * control is there room for all three options, so the list is cut short whichever way it opens.
 * Two fit, as in Sam's screenshot.
 */
const TIGHT = 60;
const HEIGHT = 180;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "select-scrolls-layout.fixture.tsx")],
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

let browser: Browser;
/** WebKit, launched by the first case that asks for it. */
let webkitBrowser: Browser | undefined;
let script: string;
let css: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  // The select's classes, its popup's included, read from source: the popup is drawn only once open.
  const sources = [
    readFileSync(join(APP, "src", "components", "ui", "select.tsx"), "utf8"),
    readFileSync(
      join(import.meta.dir, "select-scrolls-layout.fixture.tsx"),
      "utf8",
    ),
  ];
  css = await stylesheet([
    ...new Set(sources.flatMap((source) => source.split(/[\s"'`{}]+/))),
  ]);
  if (!chromiumAsked) return;
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await chromium.launch({ channel: "chromium" });
});

afterAll(async () => {
  await browser?.close();
  await webkitBrowser?.close();
}, BROWSER_TEARDOWN_MS);

/** The skins a person can pick (`src/skins/registry.ts`), each laid over the scheme's tokens. */
const SKINS = ["opendots", "openduet", "openfuse"] as const;

type Case = {
  align?: "trigger";
  theme?: "light" | "dark";
  engine?: "chromium" | "webkit";
  skin?: (typeof SKINS)[number];
};

/** The select `TIGHT` pixels above the bottom of a short window at 200% zoom, opened. */
async function opened({
  align,
  theme = "light",
  engine = "chromium",
  skin,
}: Case = {}): Promise<Page> {
  if (engine === "webkit" && !webkitBrowser) {
    const { webkit } = await import("playwright-core");
    webkitBrowser = await webkit.launch();
  }
  const on = engine === "webkit" && webkitBrowser ? webkitBrowser : browser;
  const page = await on.newPage({
    // A 1280-wide window at 200%, kept short.
    viewport: { width: 640, height: HEIGHT },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"${skin ? ` data-skin="${skin}"` : ""}><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/select.js"></script></body></html>`,
      });
    if (path === "/select.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  const query = new URLSearchParams({
    room: String(TIGHT),
    ...(align ? { align } : {}),
  });
  await page.goto(`${ORIGIN}/?${query}`);
  await page.addStyleTag({ content: css });
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole("combobox", { name: "Notifications" }).click();
  await page.locator('[data-slot="select-content"]').waitFor();
  // Past the popup's opening animation.
  await still(page);
  return page;
}

/** Whether `name`'s option lies wholly inside the part of the popup a person can see. In the page. */
function inView(name: string): boolean {
  const popup = document.querySelector(
    '[data-slot="select-content"]',
  ) as HTMLElement;
  const option = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((element) => element.textContent === name);
  if (!option) return false;
  const frame = popup.getBoundingClientRect();
  const box = option.getBoundingClientRect();
  // Not behind a scroll arrow: Base UI lays the arrow over the list's edge, and an option whose
  // middle is under it can't be pressed.
  const arrows = [
    ...popup.querySelectorAll<HTMLElement>(
      '[data-slot="select-scroll-up-button"], [data-slot="select-scroll-down-button"]',
    ),
  ]
    .filter((arrow) => getComputedStyle(arrow).display !== "none")
    .map((arrow) => arrow.getBoundingClientRect());
  const middle = (box.top + box.bottom) / 2;
  const covered = arrows.some(
    (arrow) => arrow.top <= middle && arrow.bottom >= middle,
  );
  return (
    box.top >= frame.top - 0.5 && box.bottom <= frame.bottom + 0.5 && !covered
  );
}

/** Whether `name`'s option is in view now. */
async function showing(page: Page, name: string): Promise<boolean> {
  return page.evaluate(inView, name);
}

/**
 * Until `name`'s option comes into view, as the list scrolls to it: the arrow scrolls an item at a
 * time while it is hovered, and the wheel and the keyboard scroll smoothly. Waits on the page, not
 * the clock; a list that never gets there fails the `showing` that follows.
 */
async function scrolledTo(page: Page, name: string): Promise<void> {
  // clock: a look for something that may not come, so it stops looking after this long.
  await page
    .waitForFunction(inView, name, { timeout: 3_000 })
    .catch(() => undefined);
}

async function shoot(page: Page, name: string) {
  if (shots)
    await page.screenshot({ path: join(shots, `select-scrolls-${name}.png`) });
}

describe.skipIf(!asked)("a select with less room than its options", () => {
  inChromium(
    "is cut off at first, so the case is the one Sam saw",
    async () => {
      const page = await opened();
      expect(await showing(page, "Everything")).toBe(true);
      expect(await showing(page, "Nothing")).toBe(false);
      await page.close();
    },
  );

  inChromium("its scroll-down arrow reaches the last option", async () => {
    const page = await opened();
    const arrow = page.locator('[data-slot="select-scroll-down-button"]');
    await arrow.waitFor({ state: "visible" });
    await arrow.hover();
    await scrolledTo(page, "Nothing");
    expect(await showing(page, "Nothing")).toBe(true);
    await shoot(page, "arrow-light");
    await page.close();
  });

  inChromium(
    "the wheel or trackpad reaches the last option, and pressing it chooses it",
    async () => {
      const page = await opened();
      await page.getByRole("option", { name: "Everything" }).hover();
      await page.mouse.wheel(0, 200);
      await scrolledTo(page, "Nothing");
      expect(await showing(page, "Nothing")).toBe(true);
      await page.getByRole("option", { name: "Nothing" }).click();
      await page.waitForFunction(() => document.body.dataset.chosen);
      expect(await page.evaluate(() => document.body.dataset.chosen)).toBe(
        "nothing",
      );
      await page.close();
    },
  );

  inChromium(
    "the keyboard reaches the last option, shows it, and chooses it",
    async () => {
      const page = await opened();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await scrolledTo(page, "Nothing");
      expect(await showing(page, "Nothing")).toBe(true);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.body.dataset.chosen);
      expect(await page.evaluate(() => document.body.dataset.chosen)).toBe(
        "nothing",
      );
      await page.close();
    },
  );

  inChromium(
    "drawn over its control, it still scrolls to the last option",
    async () => {
      const page = await opened({ align: "trigger" });
      await page.getByRole("option", { name: "Everything" }).hover();
      await page.mouse.wheel(0, 200);
      await scrolledTo(page, "Nothing");
      expect(await showing(page, "Nothing")).toBe(true);
      await page.close();
    },
  );

  // The arrow and the keyboard are two tests, each with its own page: together, with WebKit's first
  // launch inside the first, they ran past the per-test time on a busy runner.
  test.skipIf(!webkitAsked)(
    "in WebKit, the arrow reaches the last option",
    async () => {
      const byArrow = await opened({ engine: "webkit" });
      const arrow = byArrow.locator('[data-slot="select-scroll-down-button"]');
      await arrow.waitFor({ state: "visible" });
      await arrow.hover();
      // Base UI scrolls only on a move that moved (`movementX`/`movementY`), as a real pointer's
      // does. Playwright's WebKit reports every synthetic move as 0, 0, so the move is sent as one.
      await arrow.evaluate((element) =>
        element.dispatchEvent(
          new MouseEvent("mousemove", { bubbles: true, movementY: 2 }),
        ),
      );
      await scrolledTo(byArrow, "Nothing");
      expect(await showing(byArrow, "Nothing")).toBe(true);
      await shoot(byArrow, "arrow-webkit-light");
      await byArrow.close();
    },
  );

  test.skipIf(!webkitAsked)(
    "in WebKit, the keyboard reaches the last option",
    async () => {
      const byKeys = await opened({ engine: "webkit" });
      await byKeys.keyboard.press("ArrowDown");
      await byKeys.keyboard.press("ArrowDown");
      await scrolledTo(byKeys, "Nothing");
      expect(await showing(byKeys, "Nothing")).toBe(true);
      await byKeys.keyboard.press("Enter");
      await byKeys.waitForFunction(() => document.body.dataset.chosen);
      expect(await byKeys.evaluate(() => document.body.dataset.chosen)).toBe(
        "nothing",
      );
      await byKeys.close();
    },
  );

  for (const skin of SKINS)
    for (const theme of ["light", "dark"] as const)
      inChromium(
        `under the ${skin} skin, ${theme}, the arrow reaches the last option on the popup's own color`,
        async () => {
          const page = await opened({ skin, theme });
          expect(
            await page.evaluate(() => document.documentElement.dataset.skin),
          ).toBe(skin);
          const arrow = page.locator('[data-slot="select-scroll-down-button"]');
          await arrow.waitFor({ state: "visible" });
          const colors = await page.evaluate(() => {
            const popup = document.querySelector(
              '[data-slot="select-content"]',
            ) as HTMLElement;
            const down = popup.querySelector(
              '[data-slot="select-scroll-down-button"]',
            ) as HTMLElement;
            return [
              getComputedStyle(popup).backgroundColor,
              getComputedStyle(down).backgroundColor,
            ];
          });
          expect(colors[1]).toBe(colors[0]);
          await arrow.hover();
          await scrolledTo(page, "Nothing");
          expect(await showing(page, "Nothing")).toBe(true);
          await shoot(page, `arrow-${skin}-${theme}`);
          await page.close();
        },
      );

  inChromium(
    "in dark mode it looks the same, with its arrow on the popup's own color",
    async () => {
      const page = await opened({ theme: "dark" });
      const arrow = page.locator('[data-slot="select-scroll-down-button"]');
      await arrow.waitFor({ state: "visible" });
      const colors = await page.evaluate(() => {
        const popup = document.querySelector(
          '[data-slot="select-content"]',
        ) as HTMLElement;
        const arrow = popup.querySelector(
          '[data-slot="select-scroll-down-button"]',
        ) as HTMLElement;
        return [
          getComputedStyle(popup).backgroundColor,
          getComputedStyle(arrow).backgroundColor,
        ];
      });
      expect(colors[1]).toBe(colors[0]);
      await shoot(page, "arrow-dark");
      await page.close();
    },
  );
});
