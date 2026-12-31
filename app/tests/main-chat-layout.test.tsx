import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { browserBuild } from "./browser-bundle";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A Bot's main chat and its subthreads hold the design's measurements, in light and dark, wide and at
 * a phone's width, in Chromium and WebKit.
 *
 * Drawn in a real browser from the app's own components (main-chat-layout.fixture.tsx), with the new
 * design on. Each value below is the design's: its geometry (`#pageHeading`) and its stylesheet for
 * the parts the geometry doesn't measure (the driver bar, the line above the box, the unread line).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/main-chat-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=webkit for WebKit. With OPENBOT_APP_SHOTS=<dir> each
 * screen is saved as <scene>-<engine>-<theme>-<width>.png.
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
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };
const SCENES = ["main", "subthread", "takeover", "ask"] as const;
type Scene = (typeof SCENES)[number];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "main-chat-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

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
const css = new Map<string, string>();

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  scene: Scene,
  engine: string,
  theme: Theme,
  window: Window,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/scene/${scene}`);
  await page.locator("#pageHeading").waitFor();
  const key = `${scene}-${window.width}`;
  let sheet = css.get(key);
  if (!sheet) {
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    sheet = await stylesheet([...new Set(classes)]);
    css.set(key, sheet);
  }
  await page.addStyleTag({ content: sheet });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** What a person would see wrong anywhere: sideways scroll, or a control cut off at the edge. */
async function broken(page: Page) {
  return page.evaluate(() => ({
    sideways: document.documentElement.scrollWidth > innerWidth,
    cut: [...document.querySelectorAll("button, a")]
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return (
          rect.width > 0 && (rect.left < -0.5 || rect.right > innerWidth + 0.5)
        );
      })
      .map((control) => control.textContent?.trim() || control.tagName),
  }));
}

/** An element's box and the type it draws. */
async function look(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      // WebKit computes 14px × 1.36 as 19.040001px where Chromium says 19.04px: a length is read to
      // the hundredth of a pixel, as the boxes are to the tenth.
      const px = (value: string) =>
        value.endsWith("px")
          ? `${Math.round(Number.parseFloat(value) * 100) / 100}px`
          : value;
      return {
        height: Math.round(rect.height * 10) / 10,
        width: Math.round(rect.width * 10) / 10,
        size: px(style.fontSize),
        weight: style.fontWeight,
        line: px(style.lineHeight),
        paddingInline: `${style.paddingLeft} ${style.paddingRight}`,
        marginBlock: `${style.marginTop} ${style.marginBottom}`,
        radius: Number.parseFloat(style.borderTopLeftRadius),
        background: style.backgroundColor,
        display: style.display,
      };
    });
}

describe.skipIf(!asked)("a main chat and its subthreads", () => {
  for (const scene of SCENES)
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`${scene} in ${engine}, ${theme}, ${size.width}px`, async () => {
            const phone = size.width === PHONE.width;
            const page = await open(scene, engine, theme, size);
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `${scene}-${engine}-${theme}-${size.width}.png`,
                  ),
                });
              }
              expect(await broken(page)).toEqual({ sideways: false, cut: [] });

              // The heading: the design's #pageHeading, 15px at 610 on 22.5px; 16px on 20.8px on a phone.
              const heading = await look(page, "#pageHeading");
              expect(heading.size).toBe(phone ? "16px" : "15px");
              expect(heading.weight).toBe("610");
              // WebKit gives 1.3 × 16px as 20.799999px.
              expect(Number.parseFloat(heading.line)).toBeCloseTo(
                phone ? 20.8 : 22.5,
                2,
              );

              if (scene === "main") {
                const settings = await look(page, "#pageHeading a");
                // #botDetails: 34px tall; 44px on a phone.
                expect(settings.height).toBe(phone ? 44 : 34);
                await expectSettled(() =>
                  page
                    .getByRole("heading", { name: "Chat with Ledger" })
                    .count(),
                ).toBe(1);
              } else {
                // #backMain: the quiet 32px button; 44px square on a phone.
                const back = await look(page, "[aria-label='Back to Ledger']");
                expect(back.height).toBe(phone ? 44 : 32);
                if (phone) expect(back.width).toBe(44);
                expect(heading.height).toBeCloseTo(phone ? 20.8 : 22.5, 2);
              }

              if (scene === "main" || scene === "subthread") {
                // .newInMain: 12px/17px at 520, 21px above and 16px below; 15px and 12px on a small screen.
                const line = await look(page, "[data-slot=unread-divider]");
                expect([line.size, line.line, line.weight]).toEqual([
                  "12px",
                  "17px",
                  "520",
                ]);
                expect(line.marginBlock).toBe(
                  phone ? "15px 12px" : "21px 16px",
                );
                // .scopeLine: 24px tall, 12px on a 21px line.
                const scopeLine = await look(
                  page,
                  "[data-slot=send-scope] > div",
                );
                expect([
                  scopeLine.height,
                  scopeLine.size,
                  scopeLine.line,
                ]).toEqual([24, "12px", "21px"]);
              } else {
                // #driverBar and .takeOver: a 38px pill at 13px/560, 17px either side; 44px on a phone.
                const bar = await look(page, "[data-slot=driver-bar]");
                expect(bar.height).toBe(phone ? 44 : 38);
                // .driverInfo: 14px on a 1.36 line, at a desktop width and on a phone alike.
                const info = await look(page, "[data-slot=driver-bar] > div");
                expect([info.size, info.line]).toEqual(["14px", "19.04px"]);
                const takeOver = await look(
                  page,
                  "[data-slot=driver-bar] button[aria-describedby]",
                );
                expect([takeOver.size, takeOver.weight]).toEqual([
                  "13px",
                  "560",
                ]);
                expect(takeOver.height).toBe(phone ? 44 : 38);
                // 14px on a phone; 10px there beside Review, as the design's later rule says.
                expect(takeOver.paddingInline).toBe(
                  !phone
                    ? "17px 17px"
                    : scene === "ask"
                      ? "10px 10px"
                      : "14px 14px",
                );
                expect(takeOver.radius).toBeGreaterThanOrEqual(
                  takeOver.height / 2,
                );
                // While the Bot asks the person, Take over goes quiet: no face of its own.
                if (scene === "ask")
                  expect(takeOver.background).toBe("rgba(0, 0, 0, 0)");
                else expect(takeOver.background).not.toBe("rgba(0, 0, 0, 0)");
              }
            } finally {
              await page.close();
            }
          }, 60_000);
});
