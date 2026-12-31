import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * The personal group's Settings pages in the new design hold the design's measurements, in light and
 * dark, wide and at a phone's width, in Chromium and WebKit: Every Bot (scene every-bot), Account
 * access (security), Notifications (notifications), one kind of update's channels (notifications,
 * its routing page) and Approvals (approvals).
 *
 * Drawn in a real browser from the app's own route components (personal-settings-layout.fixture.tsx)
 * inside Settings' frame, with the new design on. The design's geometry measures these scenes' frame
 * only (#settingsScroll: 376,130.4, 1064 wide at 1440); the rows hold its settings stylesheet
 * (.setItem 44px, .setItem:has(.setSub) 60px, .wsSuffix 13px muted, the 34 by 20 switch).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/personal-settings-layout.test.tsx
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
  "every-bot": "/settings/every-bot",
  security: "/settings/account-access",
  notifications: "/settings/notifications",
  routing: "/settings/notifications/progress",
  approvals: "/settings/approvals",
} as const;
type Scene = keyof typeof SCENES;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "personal-settings-layout.fixture.tsx"),
    ],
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
  await page.locator(".redesign-page [data-slot=page-title]").waitFor();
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

/** Every row in the page's body: its height, whether it has a line under its title, and its value. */
async function rows(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll(
        "[data-slot=page-body] [data-slot=page-rows] [data-slot=item]",
      ),
    ].map((row) => {
      const value = row.querySelector("[data-slot=item-value]");
      const description = row.querySelector("[data-slot=item-description]");
      return {
        title: row.querySelector("[data-slot=item-title]")?.textContent ?? "",
        height: Math.round(row.getBoundingClientRect().height * 10) / 10,
        sub: description !== null,
        value: value?.textContent ?? null,
        valueSize: value ? getComputedStyle(value).fontSize : null,
        valueColor: value ? getComputedStyle(value).color : null,
        subColor: description ? getComputedStyle(description).color : null,
      };
    }),
  );
}

describe.skipIf(!asked)(
  "The personal group's Settings in the new design",
  () => {
    for (const scene of Object.keys(SCENES) as Scene[])
      for (const engine of engines)
        for (const theme of THEMES)
          for (const size of [WIDE, PHONE])
            test(`${scene} in ${engine}, ${theme}, ${size.width}px`, async () => {
              const phone = size.width === PHONE.width;
              const page = await open(SCENES[scene], engine, theme, size);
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
                expect(await broken(page)).toEqual({
                  sideways: false,
                  cut: [],
                });

                // The rows' column: 688px at 1440 (#settingsScroll's 1064 less 188 each side); the
                // frame's own place is held by settings-frame-layout.test.tsx.
                if (!phone) {
                  const body = await page
                    .locator("[data-slot=page-body]")
                    .evaluate(
                      (element) => element.getBoundingClientRect().width,
                    );
                  expect(body).toBe(688);
                }

                // .setItem: at least 44px; with a line under its title (.setSub), at least 60.
                const all = await rows(page);
                expect(all.length).toBeGreaterThan(0);
                for (const row of all) {
                  expect(row.height).toBeGreaterThanOrEqual(row.sub ? 60 : 44);
                  // .wsSuffix: a row's value is 13px, muted like the line under a title.
                  if (row.value !== null) expect(row.valueSize).toBe("13px");
                }

                if (scene === "every-bot") {
                  const value = (title: string) =>
                    all.find((row) => row.title === title)?.value;
                  expect(all.map((row) => row.title)).toEqual([
                    "AI providers",
                    "Routines",
                    "Memory",
                    "Skills",
                    "Connectors",
                    "Computer",
                    "Approvals",
                    "Explore Bots",
                  ]);
                  expect(value("Memory")).toBe("2 facts");
                  expect(value("Skills")).toBe("1");
                  expect(value("Approvals")).toBe("Manual");
                  expect(value("Explore Bots")).toBe("2");
                }
                if (scene === "security")
                  expect(all.map((row) => [row.title, row.value])).toEqual([
                    ["Vault", "2 logins"],
                    ["Sessions", "3"],
                    ["API keys", "1"],
                  ]);
                if (scene === "notifications") {
                  const titles = all.map((row) => row.title);
                  expect(titles.slice(0, 3)).toEqual([
                    "Proactivity",
                    "Morning brief",
                    "Checks across Bots",
                  ]);
                  expect(titles).toContain("Progress");
                  await expectSettled(() =>
                    page
                      .getByRole("link", { name: /^Morning brief/ })
                      .textContent(),
                  ).toContain("Weekdays · 8:00");
                }
                if (scene === "routing") {
                  // The switch: 34 by 20, one per channel this OpenBot carries (Teams isn't set up).
                  const switches = page.locator("[data-slot=switch]");
                  await expectSettled(() => switches.count()).toBe(3);
                  const box = await switches.first().boundingBox();
                  expect([box?.width, box?.height]).toEqual([34, 20]);
                }
                if (scene === "approvals") {
                  const group = page.getByRole("group", {
                    name: "Approval mode",
                  });
                  const choices = group.getByRole("button");
                  await expectSettled(() => choices.count()).toBe(3);
                  await expectSettled(() =>
                    group.locator("button[aria-pressed=true]").textContent(),
                  ).toContain("Follow Northstar · Manual");
                }
              } finally {
                await page.close();
              }
            }, 60_000);
  },
);
