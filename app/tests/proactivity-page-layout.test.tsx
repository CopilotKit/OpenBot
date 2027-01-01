import { beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { ownBrowsersAsked, selectedEngines } from "./browser-engines";
import { test } from "./renderer-crash";
import { cutRowWords } from "./row-words";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { browserBuild } from "./browser-bundle";

/**
 * A Bot's Proactivity tab, and the screens it opens, hold their layout from a phone to a desktop
 * window, light and dark: nothing runs past the window; each thing the Bot raised keeps Work on it,
 * Useful, Not useful and Hide whole inside its row; the Not useful popover stays on screen; the
 * paused notice's Turn back on shows whole; and Add event's Test lists the recent events it checked,
 * each saying whether it would wake the Bot.
 *
 * Rendered in real browsers, one at a time, with the app's stylesheet and the real components.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/proactivity-page-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each screen at each width, light and dark, as
 * proactivity-<browser>-<width>-<theme>-<view>.png, and the tab with the Not useful popover open.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";
const WIDTHS = { phone: 390, column: 768, desktop: 1440 } as const;
const VIEWS = {
  tab: "Proactivity is paused",
  off: "Proactivity is off for this Bot",
  learned: "characters",
  "add-event": "Only if (optional)",
  settings: "Routines",
  findings: "Show more",
} as const;
type View = keyof typeof VIEWS;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "proactivity-page-layout.fixture.tsx")],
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

/**
 * Every class these screens can draw, so what appears only after a press (the Not useful popover,
 * Add event's test results in their list) is styled as the app's build styles it. Built from the
 * page as it loaded alone, those were missing and drew unstyled.
 */
const COMPONENTS = join(APP, "src", "components");
const PRIMITIVES = [
  ...[
    "button.tsx",
    "badge.tsx",
    "switch.tsx",
    "select.tsx",
    "alert.tsx",
    "popover.tsx",
    "item.tsx",
    "tabs.tsx",
    "textarea.tsx",
    "input.tsx",
    "separator.tsx",
  ].map((file) => join(COMPONENTS, "ui", file)),
  join(COMPONENTS, "layout", "page-shell.tsx"),
  join(COMPONENTS, "layout", "page-parts.tsx"),
  join(COMPONENTS, "suggestions", "item-feedback.tsx"),
  ...readdirSync(join(COMPONENTS, "bot-proactivity")).map((file) =>
    join(COMPONENTS, "bot-proactivity", file),
  ),
].flatMap((path) => readFileSync(path, "utf8").split(/[\s"'`]+/));

let script: string;
const engines: { name: string; type: BrowserType; channel?: string }[] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  // The engines asked for (OPENBOT_APP_ENGINES, Chromium alone unless it names WebKit too).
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
      // WebKit is looked at where it is installed; Chromium is required.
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

/** Animations and transitions done, so what is measured and shot is where it rests. */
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
    timezoneId: "UTC",
  });
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  await page.clock.setFixedTime(DRAWN_AT);
  page.on("pageerror", (error) => console.error(error));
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
  } catch (error) {
    // Say what the page drew instead, so a failure here is read without opening a browser.
    const drawn = await page.evaluate(() => document.body.innerText);
    throw new Error(`The ${view} screen never drew. It drew:\n${drawn}`, {
      cause: error,
    });
  }
  if (view === "tab") {
    // Every section has read its answer.
    await page.getByText("Acme's renewal quote expires Friday").waitFor();
    await page.getByText("A new email arrives in Gmail").first().waitFor();
    await page.getByText("3 things learned").waitFor();
    await page
      .getByText("Held back by your Chief of Staff", { exact: false })
      .waitFor();
    await page
      .getByText("Raised to you by your Chief of Staff", { exact: false })
      .waitFor();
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

/**
 * Anything drawn past the window's right or left edge. The shapes inside an SVG are left to the SVG,
 * which clips them to its own box.
 */
async function pastTheWindow(page: Page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out = [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((element) => {
        if ((element as unknown as SVGElement).ownerSVGElement) return false;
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

type Box = { left: number; right: number; top: number; bottom: number };

/** Each raised item's row, and its buttons, as the browser drew them. */
async function rows(page: Page) {
  return page.evaluate(() => {
    const box = (element: Element): Box => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      };
    };
    return [...document.querySelectorAll("[data-slot=page-rows] > div")]
      .filter((row) => row.querySelector("button[aria-label='Useful']"))
      .map((row) => ({
        row: box(row),
        buttons: [...row.querySelectorAll("button")].map((button) => ({
          name: button.getAttribute("aria-label") ?? button.textContent ?? "",
          ...box(button),
        })),
      }));
  });
}

/**
 * Where the words of each row in a list start, one entry per distinct left edge. A row with a picture
 * (a raised item's app) starts its words after it, so only rows without one are measured.
 */
async function wordStarts(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-slot=page-rows] [data-slot=item]")]
      .map((row) => row.firstElementChild)
      .filter(
        (first): first is Element =>
          first?.getAttribute("data-slot") === "item-content",
      )
      .map((content) => ({
        edge: Math.round(
          (
            content.closest("[data-slot=page-rows]") as Element
          ).getBoundingClientRect().left,
        ),
        left: Math.round(content.getBoundingClientRect().left),
      })),
  );
}

/** Where a section's title starts, or on a form, its first field's label. */
async function sectionStart(page: Page) {
  return page.evaluate(() => {
    const title =
      document.querySelector("[data-slot=page-section-title]") ??
      document.querySelector("form label, [data-slot=field-label]");
    return title ? Math.round(title.getBoundingClientRect().left) : null;
  });
}

/** Add event: Gmail, its one event, the person's words, then Test. */
async function testAnEvent(page: Page) {
  await page.getByRole("combobox", { name: "Event source" }).click();
  await page.getByRole("option", { name: "Gmail" }).click();
  await page.getByRole("combobox", { name: "Event", exact: true }).click();
  await page
    .getByRole("option", { name: "A new email arrives in Gmail" })
    .click();
  await page
    .getByLabel("Only if (optional)")
    .fill("It's from a customer and they sound upset");
  await page.getByRole("button", { name: "Test", exact: true }).click();
  await page.getByRole("region", { name: "Test results" }).waitFor();
  await settled(page);
}

describe.skipIf(!asked)("a Bot's Proactivity tab", () => {
  for (const [label, width] of Object.entries(WIDTHS)) {
    test(`at ${label} width (${width}px), every screen fits, every raised item's buttons, the popover and Turn back on show whole`, async () => {
      await eachBrowser(async (name, browser) => {
        for (const view of Object.keys(VIEWS) as View[]) {
          const page = await open(browser, view, width);
          try {
            if (view === "add-event") await testAnEvent(page);
            expect({
              browser: name,
              view,
              ...(await pastTheWindow(page)),
            }).toEqual({
              browser: name,
              view,
              scrolls: false,
              out: [],
            });
            // Each app by its own name: never the broker's, never OpenBot spelled from a key.
            if (view === "tab") {
              const words = await page.locator("body").innerText();
              expect(words).toContain(
                "Gmail, Google Drive, Google Calendar, OpenBot settings",
              );
              expect(words).not.toMatch(/Composio|Openbot/);
              // Each event in plain words, never an identifier or Composio's name for it.
              expect(words).toContain("A new email arrives in Gmail");
              expect(words).not.toMatch(
                /[A-Z]+_[A-Z_]+|[a-z]+_[a-z]+\.|Trigger\b/,
              );
            }
            // The new design's Findings list: each row says where it stands.
            if (view === "findings")
              expect(
                await page
                  .locator("[data-finding]")
                  .evaluateAll((found) =>
                    found.map((one) => one.getAttribute("data-finding-state")),
                  ),
              ).toEqual(["For review", "Opened", "Dismissed"]);
            if (view === "add-event") {
              const results = page.getByRole("region", {
                name: "Test results",
              });
              await expectSettled(() =>
                results.locator("[data-would-wake=true]").count(),
              ).toBe(2);
              await expectSettled(() =>
                results.locator("[data-would-wake=false]").count(),
              ).toBe(1);
            }
            // Every list's card starts where its section's title does, and each row's words 16px
            // inside its border, as every list's rows do.
            const listed = await wordStarts(page);
            const start = (await sectionStart(page)) ?? listed[0]?.edge ?? 0;
            // Within a pixel: a title's box and a card's edge round apart by one; the border is 1px,
            // or half a pixel on a 2x screen.
            expect({
              browser: name,
              view,
              off: listed.filter(
                ({ edge, left }) =>
                  Math.abs(edge - start) > 1 ||
                  left - edge < 16 ||
                  left - edge > 18,
              ),
            }).toEqual({ browser: name, view, off: [] });
            // On the proactivity screens every row says all of itself: nothing clamped or cut with "…".
            if (view !== "settings")
              expect({
                browser: name,
                view,
                cut: await cutRowWords(page),
              }).toEqual({ browser: name, view, cut: [] });
            if (view !== "tab") continue;

            const drawn = await rows(page);
            expect(drawn).toHaveLength(2);
            for (const { row, buttons } of drawn) {
              expect(buttons.map((button) => button.name)).toEqual(
                expect.arrayContaining(["Work on it", "Useful", "Not useful"]),
              );
              for (const button of buttons)
                expect({
                  browser: name,
                  button: button.name,
                  inside:
                    button.left >= row.left - 0.5 &&
                    button.right <= row.right + 0.5,
                }).toEqual({
                  browser: name,
                  button: button.name,
                  inside: true,
                });
            }

            const turnBackOn = await steadyBox(
              page.getByRole("button", { name: "Turn back on" }),
            );
            expect(
              turnBackOn !== null && turnBackOn.x + turnBackOn.width <= width,
            ).toBe(true);

            await page
              .getByRole("button", { name: "Not useful" })
              .first()
              .click();
            // Measured where it rests, past its opening animation.
            await page.getByText("Why wasn't it useful?").waitFor();
            await settled(page);
            const popover = await steadyBox(
              page.locator("[data-slot=popover-content]"),
            );
            expect({
              browser: name,
              onScreen:
                popover !== null &&
                popover.x >= 0 &&
                popover.x + popover.width <= width,
            }).toEqual({ browser: name, onScreen: true });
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
              const file = (suffix: string) =>
                join(
                  shots,
                  `proactivity-${name}-${label}-${theme}-${suffix}.png`,
                );
              try {
                if (view === "add-event") await testAnEvent(page);
                await page.screenshot({ path: file(view), fullPage: true });
                if (view !== "tab") continue;
                await page
                  .getByRole("button", { name: "Not useful" })
                  .first()
                  .click();
                await page.getByText("Why wasn't it useful?").waitFor();
                await page.getByRole("button", { name: "Too small" }).click();
                // Off the chip, and past the buttons' color transitions, so it shows as picked.
                await page.mouse.move(0, 0);
                await settled(page);
                await page.screenshot({ path: file("not-useful") });
              } finally {
                await page.close();
              }
            }
      });
    },
    600_000,
  );
});
