import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Admin settings' pages in the new design hold the design's measurements and its sections, in light
 * and dark, wide and at a phone's width, and every destructive button and error on them is in the
 * settings page's danger colour.
 *
 * Drawn in a real browser from the app's own pages (admin-pages-layout.fixture.tsx), in Settings'
 * frame, with the new design on. Each value is the design's geometry for its scenes
 * "organization-instructions", "enterprise-history", "boundaries" and "artifact-policy"
 * (#settingsScroll), and its sections as the design's Admin settings draws them.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/admin-pages-layout.test.tsx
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

/** Each design scene, the page that draws it, and the section headings the design gives it. */
const SCENES = {
  "organization-instructions": {
    path: "/admin/instructions",
    says: ["Instructions for Northstar"],
  },
  "enterprise-history": { path: "/admin/history-sync", says: ["Sources"] },
  boundaries: {
    path: "/admin/boundaries",
    // A rule is added from the list's own row, as the design does, not from the head.
    says: ["Bots may never", "Add rule", "How rules apply"],
  },
  "artifact-policy": { path: "/admin/artifacts", says: [] as string[] },
} as const;
type Scene = keyof typeof SCENES;

/** The settings page's danger colour (redesign.css `--page-danger`), as a browser computes it. */
const DANGER: Record<Theme, string> = {
  light: "rgb(178, 38, 54)",
  dark: "rgb(255, 152, 164)",
};

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "admin-pages-layout.fixture.tsx")],
    target: "browser",
    plugins: [marksPlugin],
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
  path: string,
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
    const at = new URL(route.request().url()).pathname;
    if (at === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (at.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  await page.locator("[data-slot=page-title]").first().waitFor();
  const key = `${path}-${window.width}`;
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
      const round = (value: number) => Math.round(value * 10) / 10;
      return {
        x: round(rect.left),
        y: round(rect.top),
        width: round(rect.width),
        size: style.fontSize,
        weight: style.fontWeight,
        padding: `${style.paddingTop} ${style.paddingRight}`,
        fill: style.backgroundColor,
        ink: style.color,
      };
    });
}

describe.skipIf(!asked)("Admin settings' pages in the new design", () => {
  for (const scene of Object.keys(SCENES) as Scene[])
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`${scene} in ${engine}, ${theme}, ${size.width}px`, async () => {
            const phone = size.width === PHONE.width;
            const page = await open(SCENES[scene].path, engine, theme, size);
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

              // #settingsScroll: 376,130.4 1064 wide, padding 8 188 at 1440; 0,54 390 wide,
              // padding 8 21.25 on a phone.
              const scroll = await look(page, "[data-slot=page-scroll]");
              if (phone) {
                expect([scroll.x, scroll.y, scroll.width]).toEqual([
                  0, 54, 390,
                ]);
                expect(scroll.padding).toMatch(/^8px 21\.2\d*px$/);
              } else {
                expect(scroll.x).toBe(376);
                expect(scroll.y).toBeCloseTo(130.4, 0);
                expect(scroll.width).toBe(1064);
                expect(scroll.padding).toBe("8px 188px");
              }

              // The title: 28px at 615; 20px in a phone's one-row bar.
              const title = await look(page, "[data-slot=page-title]");
              expect([title.size, title.weight]).toEqual([
                phone ? "20px" : "28px",
                "615",
              ]);

              // The design's sections, each where a person reads it, and no action in the head:
              // the design's Admin pages act from their rows.
              for (const words of SCENES[scene].says)
                await expectSettled(() =>
                  page.getByText(words, { exact: true }).first().isVisible(),
                ).toBe(true);
              await expectSettled(() =>
                page.locator("[data-slot=page-action]").count(),
              ).toBe(0);
              // The title starts where the page's words start: the design's 564 at 1440.
              const titleBox = await look(page, "[data-slot=page-title]");
              if (!phone) expect(titleBox.x).toBe(564);
            } finally {
              await page.close();
            }
          }, 60_000);

  // A destructive button on an Admin page is filled in the settings page's danger colour, with the
  // canvas colour on it: here Artifacts' "turn off public links", which only asks for today's variant.
  for (const engine of engines)
    for (const theme of THEMES)
      test(`a destructive button on an Admin page in ${engine}, ${theme}`, async () => {
        const page = await open(
          "/admin/artifacts/turn-off/public-links",
          engine,
          theme,
          WIDE,
        );
        try {
          if (shots)
            await page.screenshot({
              path: join(
                shots,
                `artifact-turn-off-${engine}-${theme}-1440.png`,
              ),
            });
          const button = await look(
            page,
            "[data-slot=page-body] [data-slot=button][data-button-variant=destructive]",
          );
          expect(button.fill).toBe(DANGER[theme]);
          const canvas = await page.evaluate(() => {
            const probe = document.createElement("span");
            probe.style.color = "var(--background)";
            document.body.append(probe);
            const color = getComputedStyle(probe).color;
            probe.remove();
            return color;
          });
          expect(button.ink).toBe(canvas);
        } finally {
          await page.close();
        }
      }, 60_000);
});
