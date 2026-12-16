import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import {
  contrast,
  hueDistance,
  oklchToRgb,
  over,
  parseOklch,
  type Rgb,
  rgbToOklch,
} from "../../tokens/src/color";
import { scheme } from "../../tokens/src/scheme";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A destructive or warning alert, and a destructive button, read as red and as amber in dark as
 * they do in light, and their words read on them (docs/design-system.md, "Status fills").
 *
 * Seen in dark on every delete confirmation, destructive approval card and the save-to-GitHub
 * "replaces history" card: the red was gone. The dark `destructive` was a pale pink, and 10% of it
 * over the dark blue-gray surfaces painted a violet gray (hue about 294°, where red is 22°); a dark
 * warning painted a flat gray-brown. The fix is shadcn's: a red as saturated as its words allow, and
 * a 20% fill in dark.
 *
 * Measured on what the browser paints, not on the tokens: each alert, button and screen notice in
 * the shared fill (components/ui/status-tint.ts) from status-fill-paint.fixture.tsx, on the page, a
 * card, a menu and a muted row, styled by the app's
 * stylesheet. A pixel of each fill is read back as OKLCH: its hue must be within 30° of its color's
 * own, and it must be at least as colorful as the same fill is in light on a card. The alert's words
 * must read on the fill at 4.5:1 and its icon on its tile at 3:1; the button's red words at 4.5:1.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/status-fill-paint.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each page is saved as status-fill-<engine>-<theme>.png.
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
const TEXT = 4.5;
const NON_TEXT = 3;
const HUE_DRIFT = 30;
/** A painted pixel is whole 8-bit channels: allow the chroma that rounding moves. */
const ROUNDING = 0.0015;
/*
 * Where the hue is held. In light, not a muted row: light's muted is a lavender gray that turns a
 * 10% red toward rose, which still reads as red there and isn't what broke.
 */
const HUE_GROUNDS = {
  light: ["page", "card", "popover"],
  dark: ["page", "card", "popover", "muted"],
} as const;

/** How colorful a fill must be: the same fill in light, on a card, as the light scheme paints it. */
function enough(tone: "destructive" | "warning"): number {
  const color = oklchToRgb(scheme.light[tone]);
  return rgbToOklch(
    over({ ...color, alpha: 0.1 }, oklchToRgb(scheme.light.card)),
  ).c;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "status-fill-paint.fixture.tsx")],
    target: "browser",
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

let script: string;
if (asked) script = await bundle();
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

async function open(
  name: "chromium" | "webkit",
  theme: (typeof THEMES)[number],
): Promise<Page> {
  const playwright = await import("playwright-core");
  const engine = playwright[name];
  const browser =
    name === "chromium"
      ? // The CI job installs full Chromium without the headless shell.
        await engine.launch({ channel: "chromium" })
      : await engine.launch();
  browsers.push(browser);
  // One device pixel a CSS pixel, so a pixel read is the color the page paints there.
  const page = await browser.newPage({
    viewport: { width: 700, height: 1400 },
    deviceScaleFactor: 1,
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
      body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  await page.locator("[data-probe]").first().waitFor({ state: "attached" });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
  return page;
}

/** The color the page paints at one point, read from a screenshot by the browser itself. */
async function pixel(page: Page, x: number, y: number): Promise<Rgb> {
  const png = await page.screenshot({
    clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 },
  });
  const [r, g, b] = await page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2d context");
    context.drawImage(image, 0, 0);
    return [...context.getImageData(0, 0, 1, 1).data];
  }, png.toString("base64"));
  return { r: r ?? 0, g: g ?? 0, b: b ?? 0, alpha: 1 };
}

/** An element's computed text color, as sRGB, resolved by the browser's own canvas. */
async function textColor(page: Page, selector: string): Promise<Rgb> {
  const [r, g, b] = await page.locator(selector).evaluate((element) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2d context");
    context.fillStyle = getComputedStyle(element).color;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  });
  return { r: r ?? 0, g: g ?? 0, b: b ?? 0, alpha: 1 };
}

type Found = {
  what: string;
  hueOff: number;
  chroma: number;
  colorful: boolean;
  words: number;
  mark: number;
};

async function measure(
  page: Page,
  theme: (typeof THEMES)[number],
): Promise<Found[]> {
  const found: Found[] = [];
  for (const ground of ["page", "card", "popover", "muted"] as const) {
    const at = `[data-ground="${ground}"]`;
    for (const tone of ["destructive", "warning"] as const) {
      const alert = `${at} [data-probe="alert ${tone}"]`;
      const box = await page.locator(alert).boundingBox();
      if (!box) throw new Error(`no ${alert}`);
      // Inside the border, in the padding's top right, where nothing is drawn but the fill.
      const fill = await pixel(page, box.x + box.width - 8, box.y + 5);
      const icon = await page.locator(`${alert} > svg`).boundingBox();
      if (!icon) throw new Error(`no icon in ${alert}`);
      // The icon's tile, in its corner, clear of the glyph.
      const tile = await pixel(page, icon.x + 2.5, icon.y + 2.5);
      const seen = rgbToOklch(fill);
      const held = (HUE_GROUNDS[theme] as readonly string[]).includes(ground);
      found.push({
        what: `alert ${tone} on ${ground}`,
        hueOff: held
          ? Math.round(hueDistance(seen.h, parseOklch(scheme[theme][tone]).h))
          : 0,
        chroma: Math.round(seen.c * 10_000) / 10_000,
        colorful: !held || seen.c >= enough(tone) - ROUNDING,
        words:
          Math.round(
            contrast(
              await textColor(page, `${alert} [data-slot=alert-title]`),
              fill,
            ) * 100,
          ) / 100,
        mark:
          Math.round(
            contrast(await textColor(page, `${alert} > svg`), tile) * 100,
          ) / 100,
      });
      // A screen's own notice in the shared fill: the same red and amber as the alert's.
      const notice = `${at} [data-probe="screen ${tone}"]`;
      const noticeBox = await page.locator(notice).boundingBox();
      if (!noticeBox) throw new Error(`no ${notice}`);
      const noticeFill = await pixel(
        page,
        noticeBox.x + noticeBox.width - 4,
        noticeBox.y + 3,
      );
      const noticeSeen = rgbToOklch(noticeFill);
      found.push({
        what: `screen ${tone} on ${ground}`,
        hueOff: held
          ? Math.round(
              hueDistance(noticeSeen.h, parseOklch(scheme[theme][tone]).h),
            )
          : 0,
        chroma: Math.round(noticeSeen.c * 10_000) / 10_000,
        colorful: !held || noticeSeen.c >= enough(tone) - ROUNDING,
        words:
          Math.round(
            contrast(await textColor(page, notice), noticeFill) * 100,
          ) / 100,
        mark: NON_TEXT,
      });
    }
    if (ground === "muted") continue;
    const button = `${at} [data-probe="button destructive"]`;
    const box = await page.locator(button).boundingBox();
    if (!box) throw new Error(`no ${button}`);
    const fill = await pixel(page, box.x + 4, box.y + box.height / 2);
    const seen = rgbToOklch(fill);
    found.push({
      what: `button destructive on ${ground}`,
      hueOff: Math.round(
        hueDistance(seen.h, parseOklch(scheme[theme].destructive).h),
      ),
      chroma: Math.round(seen.c * 10_000) / 10_000,
      colorful: seen.c >= enough("destructive") - ROUNDING,
      words:
        Math.round(contrast(await textColor(page, button), fill) * 100) / 100,
      mark: NON_TEXT,
    });
  }
  return found;
}

describe.skipIf(!asked)("a status fill, as the browser paints it", () => {
  for (const name of engines) {
    for (const theme of THEMES) {
      test(`in ${name}, ${theme}: reads as its color, and its words read on it`, async () => {
        const page = await open(name, theme);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `status-fill-${name}-${theme}.png`),
            fullPage: true,
          });
        }
        const found = await measure(page, theme);
        console.log(`${name} ${theme}`);
        for (const each of found)
          console.log(
            `  ${each.what}: hue ${each.hueOff}° off, chroma ${each.chroma}, words ${each.words}:1, icon ${each.mark}:1`,
          );
        // Two alerts and two screen notices on each of four surfaces, a button on three.
        expect(found.length).toBe(19);
        expect(
          found.filter(
            (each) =>
              each.hueOff > HUE_DRIFT ||
              !each.colorful ||
              each.words < TEXT ||
              each.mark < NON_TEXT,
          ),
        ).toEqual([]);
      }, 120_000);
    }
  }
});
