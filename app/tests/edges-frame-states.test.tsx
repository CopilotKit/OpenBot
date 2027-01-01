import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * The new design's whole-page states and its banner strip, in a real Chromium, at 1440 by 900 and
 * 390 by 844, light and dark, on the real route tree:
 *
 * - An address the app has no page for stays at its address and shows the frame's unavailable
 *   state, with Back to Home, inside the frame. An old address still goes where it always went.
 *   Without the new design, the unknown address goes home, as it always did.
 * - Every banner stands in one strip above the content lane, each in the design's banner (the
 *   notice's type, padding and inset surface), and none under the rails toggle.
 * - A page that fails is the lane's error state, with Reload, Copy details and its details.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/edges-frame-states.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each screen.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "edges-frame-states.fixture.tsx")],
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
let browser: Promise<Browser> | undefined;

// Bundling the whole app takes longer than bun's 5 seconds on a busy machine.
beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
}, 120_000);

afterAll(async () => {
  await (await browser)?.close();
}, BROWSER_TEARDOWN_MS);

/** Style the page for every class it has drawn so far. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

type Theme = "light" | "dark";
type Viewport = { width: number; height: number };

async function open(
  path: string,
  theme: Theme,
  viewport: Viewport,
): Promise<Page> {
  if (!browser) {
    const playwright = await import("playwright-core");
    browser = playwright.chromium.launch({ channel: "chromium" });
  }
  const page = await (await browser).newPage({
    viewport,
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
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  return page;
}

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const pathname = (page: Page) => new URL(page.url()).pathname;

/** Nothing of the page runs past the window's right edge. */
async function noOverflow(page: Page) {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(wide).toBeLessThanOrEqual(0);
}

/** The page's Back starts after the rails toggle, never under it. */
async function backClearOfToggle(page: Page) {
  const toggle = page.locator("#shell-rails-toggle");
  if (!(await toggle.isVisible())) return;
  const toggleRight = await toggle.evaluate(
    (node) => node.getBoundingClientRect().right,
  );
  const backLeft = await page
    .locator(".redesign-page .settings-back")
    .evaluate((node) => node.getBoundingClientRect().left);
  expect(backLeft).toBeGreaterThanOrEqual(toggleRight);
}

describe.skipIf(!asked)("the new design's whole-page states", () => {
  for (const theme of ["light", "dark"] as const)
    for (const [size, viewport] of [
      ["desktop", DESKTOP],
      ["phone", PHONE],
    ] as const) {
      test(`an unknown address is unavailable in the frame, with the way back, ${size}, ${theme}`, async () => {
        const page = await open("/nothing-here?frame=app", theme, viewport);
        try {
          const state = page.locator('[data-frame-state="unavailable"]');
          // It draws no box of its own (`display: contents`): its page is what shows.
          await state.waitFor({ state: "attached" });
          await state.locator('[data-slot="page-title"]').waitFor();
          // In the frame, at its own address: not taken home.
          expect(pathname(page)).toBe("/nothing-here");
          await expectSettled(() =>
            page.locator(".redesign-shell").count(),
          ).toBe(1);
          await expectSettled(() =>
            page.getByRole("heading", { level: 1 }).count(),
          ).toBe(1);
          // Back: opened from a link, there is no page before it, so it goes Home.
          const back = page.locator(".redesign-page .settings-back");
          await expectSettled(() => back.getAttribute("href")).toBe("/");
          await style(page);
          await noOverflow(page);
          await backClearOfToggle(page);
          await save(page, `unavailable-${size}-${theme}`);
          await back.click();
          await expectSettled(() => pathname(page)).toBe("/");
        } finally {
          await page.close();
        }
      });
    }

  test("a deeper unknown address is unavailable too, and an old address still goes where it went", async () => {
    const page = await open("/bots/some-bot/nope?frame=app", "light", DESKTOP);
    try {
      await page
        .locator('[data-frame-state="unavailable"] [data-slot="page-title"]')
        .waitFor();
      expect(pathname(page)).toBe("/bots/some-bot/nope");
      await page.goto(`${ORIGIN}/approvals?frame=app`);
      await expectSettled(() => pathname(page)).toBe("/settings/approvals");
      await page.goto(`${ORIGIN}/chief-of-staff/tasks?frame=app`);
      await expectSettled(() => pathname(page)).toBe("/inbox");
      await expectSettled(() =>
        page.locator('[data-frame-state="unavailable"]').count(),
      ).toBe(0);
    } finally {
      await page.close();
    }
  });

  test("without the new design an unknown address goes home, as it always did", async () => {
    const page = await open(
      "/nothing-here?frame=app&redesign=0",
      "light",
      DESKTOP,
    );
    try {
      await expectSettled(() => pathname(page)).toBe("/");
      await expectSettled(() =>
        page.locator("[data-frame-state]").count(),
      ).toBe(0);
    } finally {
      await page.close();
    }
  });

  for (const theme of ["light", "dark"] as const)
    for (const [size, viewport] of [
      ["desktop", DESKTOP],
      ["phone", PHONE],
    ] as const) {
      test(`the banners stand in one strip above the lane, in the design's banner, ${size}, ${theme}`, async () => {
        const page = await open("/bots?frame=app&banners=1", theme, viewport);
        try {
          const strip = page.locator('[data-slot="banner-strip"]');
          await strip
            .getByRole("complementary", { name: "Self-host OpenBot" })
            .waitFor();
          await strip
            .getByRole("complementary", { name: "Organization" })
            .waitFor();
          await style(page);
          // Every bar across the top of the frame is a banner in the strip, none in the lane.
          const bars = await page.evaluate(() => {
            const main = document.querySelector(".shell-main");
            return [...(main?.querySelectorAll("aside[aria-label]") ?? [])]
              .filter((bar) => !bar.closest(".shell-lane"))
              .map((bar) => ({
                name: bar.getAttribute("aria-label"),
                shared: bar.getAttribute("data-slot") === "top-banner",
                inStrip: !!bar.closest('[data-slot="banner-strip"]'),
              }));
          });
          expect(bars.length).toBe(2);
          for (const bar of bars) {
            expect(bar.shared).toBe(true);
            expect(bar.inStrip).toBe(true);
          }
          // The design's notice: 13px on the inset surface, 9px by 12px.
          const look = await strip
            .locator('[data-slot="top-banner"]')
            .first()
            .evaluate((bar) => {
              const css = getComputedStyle(bar);
              const probe = document.createElement("div");
              probe.style.background = "var(--card)";
              bar.append(probe);
              const card = getComputedStyle(probe).backgroundColor;
              probe.remove();
              return {
                size: css.fontSize,
                padTop: css.paddingTop,
                padLeft: css.paddingLeft,
                background: css.backgroundColor,
                card,
              };
            });
          expect(look.size).toBe("13px");
          expect(look.padTop).toBe("9px");
          expect(look.padLeft).toBe("12px");
          expect(look.background).toBe(look.card);
          // The rails toggle sits in the lane, under the strip, never over a banner.
          const stripBottom = await strip.evaluate(
            (node) => node.getBoundingClientRect().bottom,
          );
          const toggle = page.locator("#shell-rails-toggle");
          if (await toggle.isVisible()) {
            const top = await toggle.evaluate(
              (node) => node.getBoundingClientRect().top,
            );
            expect(top).toBeGreaterThanOrEqual(stripBottom);
          }
          await noOverflow(page);
          await save(page, `banners-${size}-${theme}`);
        } finally {
          await page.close();
        }
      });
    }

  for (const theme of ["light", "dark"] as const)
    for (const [size, viewport] of [
      ["desktop", DESKTOP],
      ["phone", PHONE],
    ] as const) {
      test(`a page that fails is the lane's error state, with its presses, ${size}, ${theme}`, async () => {
        const page = await open("/?frame=error", theme, viewport);
        try {
          const state = page.locator('[data-frame-state="error"]');
          await state.locator('[data-slot="page-title"]').waitFor();
          await expectSettled(() =>
            page.locator(".redesign-shell").count(),
          ).toBe(1);
          await page.getByRole("button", { name: "Reload" }).waitFor();
          await page.getByRole("button", { name: "Copy details" }).waitFor();
          await page
            .getByRole("region", { name: "Error details" })
            .locator("pre")
            .waitFor();
          await style(page);
          await noOverflow(page);
          await backClearOfToggle(page);
          await save(page, `error-${size}-${theme}`);
        } finally {
          await page.close();
        }
      });
    }
});
