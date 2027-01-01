import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { addStyle } from "./page-style";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Home's Workspace button, the Workspace panel and Explore Bots in the new design, in a real
 * Chromium, light and dark, on a computer's screen and a phone's, held to the design's measurements:
 * the button in Home's head just before Search (32px, 6px apart; 44px and touching on a phone), Workspace's rows
 * (42px, 48px on a phone) in three groups 14px apart, and Explore Bots opening in the same panel.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bots-panel-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each step.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bots-panel-layout.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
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
let browser: Browser | undefined;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

/** Style the page for every class it has drawn so far. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await addStyle(page, await stylesheet([...new Set(classes)]));
  await still(page);
}

type Theme = "light" | "dark";

async function open(
  theme: Theme,
  viewport: { width: number; height: number },
): Promise<Page> {
  if (!browser) {
    const playwright = await import("playwright-core");
    browser = await playwright.chromium.launch({ channel: "chromium" });
  }
  const page = await browser.newPage({
    viewport,
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  // A stated moment, so nothing drawn depends on when the test runs (browser-clock-pinned.test.ts).
  await page.clock.setFixedTime(new Date("2026-12-31T12:00:00Z"));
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

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

/** An element's box and the computed values the design measures. An empty box throws. */
async function measure(page: Page, selector: string) {
  const found = await page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const box = element.getBoundingClientRect();
      const css = getComputedStyle(element);
      return {
        x: box.x,
        y: box.y,
        w: box.width,
        h: box.height,
        right: window.innerWidth - box.right,
        size: Number.parseFloat(css.fontSize),
      };
    });
  if (found.w === 0 || found.h === 0)
    throw new Error(
      `${selector} is ${found.w}x${found.h}: measured before the page's classes were styled, or not drawn at all.`,
    );
  return found;
}

const near = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected)).toBeLessThan(1);

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** The design's values, by device. */
const WANT = {
  desktop: { button: { gap: 6, size: 32 }, row: 42, rowSize: 13.5 },
  phone: { button: { gap: 0, size: 44 }, row: 48, rowSize: 15 },
} as const;

describe.skipIf(!asked)("Workspace and Explore Bots in the side panel", () => {
  for (const theme of ["light", "dark"] as const)
    for (const [device, viewport] of [
      ["desktop", DESKTOP],
      ["phone", PHONE],
    ] as const) {
      test(`${device}, ${theme}: Home's Workspace button, its panel and Explore Bots hold the design's values`, async () => {
        const page = await open(theme, viewport);
        try {
          const want = WANT[device];
          const button = page.getByRole("button", { name: "Workspace" });
          await button.waitFor();
          await style(page);
          // Just before Search, on its line, its size, the design's gap apart (`#homeTools`).
          const drawn = await measure(page, ".shell-workspace");
          const search = await measure(page, ".head-search");
          near(drawn.w, want.button.size);
          near(drawn.h, want.button.size);
          near(drawn.y, search.y);
          near(search.x - (drawn.x + drawn.w), want.button.gap);
          await save(page, `home-${device}-${theme}`);

          await button.click();
          const workspace = page.getByRole("navigation", { name: "Workspace" });
          await workspace.waitFor();
          await style(page);
          // The design hides the button while a panel is open.
          await button.waitFor({ state: "detached" });
          const row = await measure(page, ".workspace .bot-settings-row");
          near(row.h, want.row);
          near(row.size, want.rowSize);
          // 14px between groups, and no rule.
          const gaps = await page
            .locator(".workspace-group")
            .evaluateAll((groups) =>
              groups
                .slice(1)
                .map(
                  (group, at) =>
                    group.getBoundingClientRect().top -
                    (groups[at] as Element).getBoundingClientRect().bottom,
                ),
            );
          expect(gaps.length).toBe(2);
          for (const gap of gaps) near(gap, 14);
          await save(page, `workspace-${device}-${theme}`);

          await page.getByRole("button", { name: /^Explore Bots/ }).click();
          await page
            .locator(".side-panel")
            .getByText("Growth Analyst")
            .first()
            .waitFor();
          await style(page);
          await save(page, `explore-bots-${device}-${theme}`);
          // Back returns to Workspace.
          await page.getByRole("button", { name: /^Back/ }).click();
          await workspace.waitFor();
        } finally {
          await page.close();
        }
      });
    }
});
