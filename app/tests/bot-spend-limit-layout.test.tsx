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
 * A Bot's spend limit in the new design holds the design's measurements, light and dark, wide and at
 * a phone's width: Monthly spend, a Bot's own limit page (`setBudget`: under its limit, at it, with no
 * limit, and read by somebody who can't change it), and `manage_bot_spend_limit`'s cards.
 *
 * The design's stylesheet (prototype 3458-3464): `.costMeter` 5 tall, 3 round, on the hover wash, the
 * ink colour, #d28d35 near the limit and the alert colour at it; `.extraNumber` a 1px rule, 3 round,
 * 10px 12px inside, 16px and at least 44 tall on a phone.
 *
 * Drawn in a real browser from the app's own components (bot-spend-limit-layout.fixture.tsx) inside
 * Settings' frame.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-spend-limit-layout.test.tsx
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
const SCENES = {
  "monthly-spend": { path: "/admin/spend", ready: "[data-slot=item]" },
  "limit-under": { path: "/admin/spend/b1", ready: "[data-spend-form]" },
  "limit-reached": { path: "/admin/spend/b2", ready: "[data-spend-form]" },
  "limit-none": { path: "/admin/spend/b3", ready: "[data-spend-form]" },
  "limit-read-only": {
    path: "/admin/spend/b4",
    ready: "[data-spend-read-only]",
  },
  cards: {
    path: "/",
    ready: '[data-part="call-bot-spend-raised"] [data-bot-spend]',
  },
} as const;
type Scene = keyof typeof SCENES;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-spend-limit-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // Settings' frame reaches the models' marks, which the app's build reads with `import.meta.glob`.
    plugins: [marksPlugin],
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
  const dir = packageDir(name ?? id);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice((name ?? id).length)}`;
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
  const { path, ready } = SCENES[scene];
  await page.goto(`${ORIGIN}${path}`);
  try {
    await page.locator(ready).first().waitFor({ timeout: 15_000 });
  } catch (error) {
    console.error(
      path,
      await page.evaluate(() => document.body.innerHTML.slice(0, 3000)),
    );
    throw error;
  }
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** What a person would see wrong anywhere: sideways scroll, or a control cut off at the edge. */
async function broken(page: Page) {
  return page.evaluate(() => ({
    sideways: document.documentElement.scrollWidth > innerWidth,
    cut: [...document.querySelectorAll("button, a, input")]
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return (
          rect.width > 0 && (rect.left < -0.5 || rect.right > innerWidth + 0.5)
        );
      })
      .map((control) => control.textContent?.trim() || control.tagName),
  }));
}

/** Each bar's track and fill, as drawn. */
function bars(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-slot="spend-bar"]')].map((bar) => {
      const track = bar.querySelector(
        '[data-slot="progress-track"]',
      ) as HTMLElement;
      const fill = bar.querySelector(
        '[data-slot="progress-indicator"]',
      ) as HTMLElement;
      return {
        state: bar.getAttribute("data-spend-state") ?? "",
        height: track.getBoundingClientRect().height,
        radius: getComputedStyle(track).borderTopLeftRadius,
        track: getComputedStyle(track).backgroundColor,
        fill: getComputedStyle(fill).backgroundColor,
      };
    }),
  );
}

/** The colours the design names, as this theme draws them. */
function colours(page: Page) {
  return page.evaluate(() => {
    const probe = document.createElement("span");
    document.body.append(probe);
    const read = (value: string) => {
      probe.style.color = value;
      return getComputedStyle(probe).color;
    };
    const out = {
      ink: read("var(--foreground)"),
      hover: read("var(--accent)"),
      alert: read("var(--alert)"),
    };
    probe.remove();
    return out;
  });
}

describe.skipIf(!asked)("A Bot's spend limit in the new design", () => {
  for (const scene of Object.keys(SCENES) as Scene[])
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
                  fullPage: true,
                  path: join(
                    shots,
                    `${scene}-${engine}-${theme}-${size.width}.png`,
                  ),
                });
              }
              expect(await broken(page)).toEqual({ sideways: false, cut: [] });
              const drawn = await bars(page);
              const named = await colours(page);
              // `.costMeter`: 5 tall, 3 round, on the hover wash; ink, #d28d35 near, alert at the limit.
              for (const bar of drawn) {
                expect(bar.height).toBe(5);
                expect(bar.radius).toBe("3px");
                expect(bar.track).toBe(named.hover);
                expect(bar.fill).toBe(
                  bar.state === "near"
                    ? "rgb(210, 141, 53)"
                    : bar.state === "reached"
                      ? named.alert
                      : named.ink,
                );
              }
              if (scene === "monthly-spend") {
                // Each row opens that Bot's limit page.
                await expectSettled(() =>
                  page.locator('a[href="/admin/spend/b1"]').count(),
                ).toBe(1);
                return;
              }
              if (scene === "cards") {
                expect(drawn.map((bar) => bar.state)).toEqual(
                  expect.arrayContaining(["near", "reached"]),
                );
                return;
              }
              await expectSettled(() =>
                page.locator("[data-slot=page-title]").first().textContent(),
              ).toBe("Spend this month");
              await expectSettled(() =>
                page.locator('[data-spend-state="reached"].org-pill').count(),
              ).toBe(scene === "limit-reached" ? 1 : 0);
              if (scene === "limit-none") expect(drawn).toEqual([]);
              else expect(drawn.length).toBe(1);
              if (scene === "limit-read-only") {
                await expectSettled(() =>
                  page.getByRole("button", { name: "Save" }).count(),
                ).toBe(0);
                await expectSettled(() =>
                  page.getByRole("spinbutton").count(),
                ).toBe(0);
                return;
              }
              // `.extraNumber`: a 1px rule, 3 round, 10px 12px inside; 16px and 44 tall on a phone.
              const field = await page
                .getByRole("spinbutton", { name: "Monthly limit in USD" })
                .evaluate((input) => {
                  const style = getComputedStyle(input);
                  return {
                    border: style.borderTopWidth,
                    radius: style.borderTopLeftRadius,
                    padding: style.padding,
                    size: style.fontSize,
                    height: input.getBoundingClientRect().height,
                    background: style.backgroundColor,
                  };
                });
              expect(field.border).toBe("1px");
              expect(field.radius).toBe("3px");
              expect(field.padding).toBe("10px 12px");
              expect(field.background).toBe(named.hover);
              if (phone) {
                expect(field.size).toBe("16px");
                expect(field.height).toBeGreaterThanOrEqual(44);
              }
              await expectSettled(() =>
                page.getByRole("button", { name: "Save" }).count(),
              ).toBe(1);
              await expectSettled(() =>
                page
                  .getByRole("button", {
                    name: scene === "limit-none" ? "Cancel" : "Remove limit",
                  })
                  .count(),
              ).toBe(1);
            } finally {
              await page.close();
            }
          }, 60_000);
});
