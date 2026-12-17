import { beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked, selectedEngines } from "./browser-engines";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";

/**
 * Bot admin's home, a Bot's Overview with its Model popover, and its Routines & triggers tab hold
 * their layout from a narrow window to a desktop one, light and dark: nothing runs past the window
 * (the home's table scrolls inside its own card on a narrow window, as the audit log's does); the
 * Participants facepile draws four faces then +N; a Bot somebody else keeps private is listed but
 * opens nothing; the header's Open chat and close button sit on the title's line; and the Model
 * popover stays on screen with the allowed models read-only.
 *
 * Rendered in real browsers, one at a time, with the app's stylesheet and the real components.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-admin-screens-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each screen at each width, light and dark, as
 * bot-admin-<browser>-<width>-<theme>-<view>.png. OPENBOT_APP_ENGINES=chromium,webkit adds Safari's
 * engine.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDTHS = { narrow: 768, desktop: 1440 } as const;
const VIEWS = {
  home: "Support desk",
  overview: "Answer from the help centre first.",
  model: "Answer from the help centre first.",
  routines: "Weekly ticket digest",
} as const;
type View = keyof typeof VIEWS;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "bot-admin-screens-layout.fixture.tsx"),
    ],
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

/** Every class these screens can draw, so what appears only after a press (the popover) is styled. */
const COMPONENTS = join(APP, "src", "components");
const PRIMITIVES = [
  ...[
    "button.tsx",
    "badge.tsx",
    "popover.tsx",
    "item.tsx",
    "tabs.tsx",
    "table.tsx",
    "card.tsx",
    "radio-group.tsx",
    "tooltip.tsx",
    "separator.tsx",
    "avatar.tsx",
  ].map((file) => join(COMPONENTS, "ui", file)),
  join(COMPONENTS, "layout", "page-shell.tsx"),
  join(COMPONENTS, "layout", "page-parts.tsx"),
  join(COMPONENTS, "bot-profile", "default-model.tsx"),
  ...readdirSync(join(COMPONENTS, "bot-admin")).map((file) =>
    join(COMPONENTS, "bot-admin", file),
  ),
].flatMap((path) =>
  existsSync(path) ? readFileSync(path, "utf8").split(/[\s"'`]+/) : [],
);

let script: string;
const engines: { name: string; type: BrowserType; channel?: string }[] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  const selected = selectedEngines(process.env.OPENBOT_APP_ENGINES);
  engines.push({
    name: "chromium",
    type: playwright.chromium,
    channel: "chromium",
  });
  if (selected.has("webkit"))
    engines.push({ name: "webkit", type: playwright.webkit });
});

/** Each engine in turn, one browser open at a time, always closed. */
async function eachBrowser(
  use: (name: string, browser: Browser) => Promise<void>,
) {
  for (const { name, type, channel } of engines) {
    let browser: Browser;
    try {
      browser = await type.launch(channel ? { channel } : {});
    } catch (error) {
      if (name === "chromium") throw error;
      console.warn(`${name} not installed, skipped: ${String(error)}`);
      continue;
    }
    try {
      await use(name, browser);
    } finally {
      await browser.close();
    }
  }
}

const settled = (page: Page) =>
  page.waitForFunction(() => document.getAnimations().length === 0);

async function open(
  browser: Browser,
  view: View,
  width: number,
  theme: "light" | "dark" = "light",
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    deviceScaleFactor: 2,
  });
  // A stated midday, so "Next run in 3 days" and every other time draws the same words any hour.
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  page.on("pageerror", (error) => console.error(error));
  // A screen that throws draws the router's error screen and logs why: say it here.
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("404"))
      console.error(`[${view}] ${message.text()}`);
  });
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/page.js"></script></body></html>`,
      });
    if (path === "/page.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?view=${view}`);
  try {
    await page.getByText(VIEWS[view]).first().waitFor();
    if (view === "home") await page.getByText("1,284").waitFor();
    if (view === "overview" || view === "model")
      await page.getByText("Claude Sonnet 4.5", { exact: false }).waitFor();
  } catch (error) {
    const drawn = await page.evaluate(
      () =>
        `${document.body.innerText}\n${document.body.innerHTML.slice(0, 2000)}`,
    );
    const unanswered = await page.evaluate(() => [
      ...((window as unknown as { unanswered?: Set<string> }).unanswered ?? []),
    ]);
    throw new Error(
      `The ${view} screen never drew. It drew:\n${drawn}\nUnanswered: ${unanswered.join(", ")}`,
      { cause: error },
    );
  }
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({
    content: await stylesheet([
      ...new Set([...classes, ...PRIMITIVES]),
      "bg-background",
      "text-foreground",
      "dark",
    ]),
  });
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  return page;
}

/** Open the Model row's popover and wait for it to rest. */
async function openModel(page: Page) {
  await page.getByRole("button", { name: /^Model/ }).click();
  await page.getByText("Allowed models").waitFor();
  await page.mouse.move(0, 0);
  await settled(page);
}

/**
 * Anything drawn past the window's edges, outside a box that scrolls on its own (the home's table
 * scrolls inside its card on a narrow window). SVG shapes are left to their SVG.
 */
async function pastTheWindow(page: Page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const scrollsItself = (element: Element) => {
      for (let up = element.parentElement; up; up = up.parentElement) {
        const overflow = getComputedStyle(up).overflowX;
        if (overflow === "auto" || overflow === "scroll") return true;
      }
      return false;
    };
    const out = [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((element) => {
        if ((element as unknown as SVGElement).ownerSVGElement) return false;
        if (scrollsItself(element)) return false;
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return false;
        return box.right > width + 1 || box.left < -1;
      })
      .map(
        (element) =>
          `${element.tagName} ${element.getAttribute("data-slot") ?? ""} ${element.textContent?.slice(0, 40) ?? ""}`,
      );
    return { scrolls: document.documentElement.scrollWidth > width, out };
  });
}

describe.skipIf(!asked)("Bot admin's screens", () => {
  for (const [label, width] of Object.entries(WIDTHS)) {
    test(`at ${label} width (${width}px), every screen fits, and the home, header and Model popover draw as they should`, async () => {
      await eachBrowser(async (name, browser) => {
        for (const view of Object.keys(VIEWS) as View[]) {
          const page = await open(browser, view, width);
          try {
            if (view === "model") await openModel(page);
            expect({
              browser: name,
              view,
              ...(await pastTheWindow(page)),
            }).toEqual({ browser: name, view, scrolls: false, out: [] });

            if (view === "home") {
              // Four faces then +N, on the Bot with seven on it.
              const row = page.getByRole("row", { name: /Support desk/ });
              expect(await row.getByText("+3").isVisible()).toBe(true);
              // Somebody else's private Bot is listed, and opens nothing.
              const payroll = page.getByRole("row", {
                name: /Private to its owner/,
              });
              expect(await payroll.getByRole("link").count()).toBe(0);
              // Every other Bot opens.
              expect(
                await page
                  .getByRole("link", { name: /Support desk|Sales notes/ })
                  .count(),
              ).toBeGreaterThanOrEqual(2);
            }

            if (view === "overview" || view === "model") {
              // Open chat and the close button sit on the title's line, inside the window.
              const title = await page
                .getByRole("heading", { level: 1 })
                .boundingBox();
              const close = await page
                // A router link drawn as a Button, which says it is a button (ui/button.tsx).
                .getByRole("button", {
                  name: "Close this Bot and go back to Bot admin",
                })
                .boundingBox();
              expect(title && close).toBeTruthy();
              if (title && close) {
                expect(close.x + close.width).toBeLessThanOrEqual(width);
                expect(Math.abs(close.y - title.y)).toBeLessThan(24);
              }
              // Six tabs, Overview the one open.
              expect(await page.getByRole("tab").count()).toBe(6);
              // The first thing drawn sits 32px under the tabs, as on every tabbed page (the
              // layout skill's rhythm), not 80px under an empty wrapper.
              const gap = await page.evaluate(() => {
                const nav = document
                  .querySelector("[role=tablist]")
                  ?.closest("nav");
                let next = nav?.nextElementSibling;
                while (next && next.getBoundingClientRect().height === 0)
                  next = next.nextElementSibling;
                if (!nav || !next) return null;
                const first = next.querySelector("*") ?? next;
                return Math.round(
                  Math.min(
                    next.getBoundingClientRect().top,
                    first.getBoundingClientRect().top,
                  ) - nav.getBoundingClientRect().bottom,
                );
              });
              expect({ browser: name, view, gap }).toEqual({
                browser: name,
                view,
                gap: 32,
              });
            }

            if (view === "model") {
              const popover = await page
                .locator("[data-slot=popover-content]")
                .boundingBox();
              expect(
                popover !== null &&
                  popover.x >= 0 &&
                  popover.x + popover.width <= width,
              ).toBe(true);
              // Allowed models read-only until they can be chosen.
              expect(
                await page
                  .getByRole("radio", { name: "Only specific models" })
                  .isDisabled(),
              ).toBe(true);
            }
          } finally {
            await page.close();
          }
        }
      });
    }, 240_000);
  }

  test.skipIf(!shots)(
    "screenshots of each screen at each width, light and dark",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await eachBrowser(async (name, browser) => {
        for (const [label, width] of Object.entries(WIDTHS))
          for (const theme of ["light", "dark"] as const)
            for (const view of Object.keys(VIEWS) as View[]) {
              const page = await open(browser, view, width, theme);
              try {
                if (view === "model") await openModel(page);
                await page.screenshot({
                  path: join(
                    shots,
                    `bot-admin-${name}-${label}-${theme}-${view}.png`,
                  ),
                  fullPage: view !== "model",
                });
              } finally {
                await page.close();
              }
            }
      });
    },
    600_000,
  );
});
