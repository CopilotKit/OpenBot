import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Locator, Page } from "playwright-core";
import { SIDEBAR_MIN_WIDTH } from "@/lib/sidebar";
import { expectSettled } from "../../tests/support/settled-read";
import { personBody } from "./accounts-api";
import { bundle, packageDir, stylesheet } from "./artifacts-screens.harness";
import { answerBotAttention, answerBotsList } from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { CONVERSATIONS_PATH, conversationPage } from "./conversations-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { pathOf } from "./schedules-api";

/**
 * Every section's name on the strip is written in full, at every width and zoom, in light and dark.
 *
 * REPORTED FROM DOGFOODING (v1.2.16, OpenBot Desktop on macOS and the web app): the strip showed the
 * Chief of Staff as "Chief of …". Its name was cut to one line with an ellipsis, so a person saw a
 * section they could not name, under Chats and above Bots.
 *
 * The leaders never cut a rail's label: Material's navigation rail breaks a long label onto a
 * second line rather than truncating it, and Apple's HIG and Slack keep each label to a word or two.
 * So a name that is too long for the strip wraps onto a second line under its icon, and none is cut.
 *
 * Drawn in a real browser, in the app's real frame with its real strip and the main menu's real
 * destinations (`lib/navigation.ts`), because whether a name fits is a matter of the real font, the
 * real strip's width and the browser's own text layout. Chromium and WebKit; a desktop window's
 * width, where the strip sits beside the page, and a phone's, where it is in a sheet; at 100% and
 * 200% zoom.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/strip-labels-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each case's strip is saved as strip-labels-<engine>-<theme>-<width>-<zoom>.png.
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

const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";

/** A desktop window, where the strip sits beside the page; and a phone, where it is in a sheet. */
const WIDE = 1280;
const NARROW = 390;
const THEMES = ["light", "dark"] as const;
const ZOOMS = [1, 2];

/** The longest name a section may have on the strip: two lines under its icon, as Material's rail. */
const MOST_LINES = 2;

/** The API's answer to one request, as the routes of a real server would give it. */
async function answer(
  url: string,
  method: string,
): Promise<{ status: number; body: string } | undefined> {
  const path = pathOf(url);
  const json = (value: unknown, status = 200) => ({
    status,
    body: JSON.stringify(value),
  });
  if (path === `${ORGANIZATION}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      builtInBots: true,
    });
  if (path === `${ORGANIZATION}/people/me`)
    return json({
      person: personBody({
        id: "dana",
        name: "Dana Reyes",
        email: "dana.reyes@northwind.example",
        role: "admin",
      }),
      openbotVersion: "v1.2.16",
    });
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (method === "GET" && path === CONVERSATIONS_PATH)
    return json(conversationPage([]));
  const served =
    answerBotsList(url, { method }, { visible: [] }) ??
    answerBotAttention(url, { method }, { bots: [] });
  return served
    ? { status: served.status, body: await served.text() }
    : undefined;
}

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  // The app's frame with its real strip, as the Bots strip test draws it.
  script = await bundle("bots-rail-page.fixture.tsx");
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** Every class the page draws with, styled by one stylesheet built from them. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await still(page);
}

async function open(
  engine: string,
  width: number,
  theme: (typeof THEMES)[number],
  zoom: number,
) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = route.request().url();
    const path = new URL(url).pathname;
    if (path === "/fixture.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      const served = await answer(url, route.request().method());
      return served
        ? route.fulfill({
            status: served.status,
            contentType: "application/json",
            body: served.body,
          })
        : route.fulfill({ status: 404, json: { detail: "Not found." } });
    }
    // The browser's own zoom, as a person sets it with ⌘+ or Ctrl++: the whole page, text included.
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}; zoom: ${zoom}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.locator("main").getByRole("heading", { level: 1 }).waitFor();
  await style(page);
  // Where the window is too narrow for the strip beside the page, it is in a sheet: open it.
  const show = page.getByRole("button", { name: "Show sidebar" });
  if (await show.isVisible()) {
    await show.click();
    await page.getByRole("dialog").waitFor();
    // Styled again for the sheet's own classes, which the page had none of before it opened.
    await style(page);
  }
  // The strip's own text, once the font it is drawn in has loaded: a fallback font measures wrong.
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page;
}

/** The strip on screen: beside the page, or in the narrow window's sheet. */
function sections(page: Page): Locator {
  return page.getByRole("navigation", { name: "Sections" }).filter({
    visible: true,
  });
}

/** What a person sees of each section's name, measured as the browser laid it out. */
type Measured = {
  /** The name as written under the icon. */
  text: string;
  /** Wider than the room it has, so some of it is hidden or cut with an ellipsis. */
  cut: boolean;
  /** Past the strip's own edges, so some of it is drawn outside the strip. */
  outside: boolean;
  /** How many lines it takes. */
  lines: number;
  /** Over the next section's icon. */
  overlapsNext: boolean;
};

async function measure(nav: Locator): Promise<Measured[]> {
  return nav.evaluate((element) => {
    const strip = element.closest('[data-slot="strip"]') ?? element;
    const edges = strip.getBoundingClientRect();
    const labels = [
      ...element.querySelectorAll<HTMLElement>('[data-slot="strip-label"]'),
    ];
    return labels.map((label, index) => {
      const box = label.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(label);
      // Each line of text is one rectangle per line box; the text's own extent, not the box's.
      const tops = new Set(
        [...range.getClientRects()].map((rect) => Math.round(rect.top)),
      );
      const text = range.getBoundingClientRect();
      const next = labels[index + 1]
        ?.closest("a, button")
        ?.querySelector('[data-slot="strip-icon"]')
        ?.getBoundingClientRect();
      return {
        text: label.textContent ?? "",
        cut:
          label.scrollWidth > label.clientWidth + 0.5 ||
          label.scrollHeight > label.clientHeight + 0.5,
        outside: text.left < edges.left - 0.5 || text.right > edges.right + 0.5,
        lines: tops.size,
        overlapsNext: next !== undefined && box.bottom > next.top + 0.5,
      };
    });
  });
}

/** The strip on screen, saved as a picture, for the before-and-after comparison. */
async function shot(nav: Locator, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  const strip = nav.locator('xpath=ancestor::*[@data-slot="strip"][1]');
  await strip.screenshot({ path: join(shots, `strip-labels-${name}.png`) });
}

describe.skipIf(!asked)("every section's name on the strip", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of [NARROW, WIDE])
        for (const zoom of ZOOMS)
          test(`is written in full in ${engine}, ${theme}, at ${width}px and ${zoom * 100}% zoom`, async () => {
            const page = await open(engine, width, theme, zoom);
            try {
              const nav = sections(page);
              /*
               * The section from the report, the Chief of Staff, is a row at the top of the
               * Conversations panel now, not on the strip; the strip's longest name, Routines,
               * stands in for it, by its role and its whole name, on screen.
               */
              const routines = nav.getByRole("link", {
                name: "Routines",
                exact: true,
              });
              await routines.waitFor();
              await expectSettled(() => routines.isVisible()).toBe(true);
              await expectSettled(() =>
                nav
                  .getByRole("link", { name: "Chief of Staff", exact: true })
                  .count(),
              ).toBe(0);
              await shot(nav, `${engine}-${theme}-${width}-${zoom}`);
              const measured = await measure(nav);
              // The whole main menu is there: Chats and every primary destination on the strip.
              expect(measured.length).toBeGreaterThanOrEqual(6);
              for (const label of measured) {
                // What is written is the name a screen reader says, all of it.
                const item = nav
                  .getByRole("link", { name: label.text, exact: true })
                  .or(
                    nav.getByRole("button", { name: label.text, exact: true }),
                  );
                await expectSettled(() => item.isVisible()).toBe(true);
                expect({ label: label.text, cut: label.cut }).toEqual({
                  label: label.text,
                  cut: false,
                });
                expect({ label: label.text, outside: label.outside }).toEqual({
                  label: label.text,
                  outside: false,
                });
                expect(label.lines).toBeLessThanOrEqual(MOST_LINES);
                expect({
                  label: label.text,
                  overlapsNext: label.overlapsNext,
                }).toEqual({ label: label.text, overlapsNext: false });
              }
            } finally {
              await page.close();
            }
          }, 30_000);
});

describe.skipIf(!asked)("the main navigation rail can be hidden", () => {
  for (const engine of engines)
    test(`hides and restores the rail independently of the sidebar in ${engine}`, async () => {
      const page = await open(engine, WIDE, "light", 1);
      try {
        const sidebar = page.locator('[data-slot="sidebar"][data-state]');
        const gap = sidebar.locator('[data-slot="sidebar-gap"]');
        const sidebarKey = await page.evaluate(() =>
          /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta" : "Control",
        );
        await page.keyboard.press(`${sidebarKey}+b`);
        await expectSettled(() => sidebar.getAttribute("data-state")).toBe(
          "collapsed",
        );
        await expectSettled(() => sections(page).count()).toBe(1);
        await style(page);
        const before = await gap.evaluate(
          (element) => element.getBoundingClientRect().width,
        );
        expect(before).toBeGreaterThan(0);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `rail-${engine}-before.png`),
          });
        }
        await page.keyboard.press(`${sidebarKey}+Alt+b`);
        await expectSettled(() => sections(page).count()).toBe(0);
        // The shortcut does not reopen the panel; the gap really disappears.
        await expectSettled(() => sidebar.getAttribute("data-state")).toBe(
          "collapsed",
        );
        await style(page);
        await expectSettled(() =>
          gap.evaluate((element) => element.getBoundingClientRect().width),
        ).toBe(0);
        if (shots) {
          await page.screenshot({
            path: join(shots, `rail-${engine}-hidden.png`),
          });
        }
        await page.keyboard.press(`${sidebarKey}+Alt+b`);
        await expectSettled(() => sections(page).count()).toBe(1);
        await expectSettled(() => sidebar.getAttribute("data-state")).toBe(
          "collapsed",
        );
        await style(page);
        await expectSettled(() =>
          gap.evaluate((element) => element.getBoundingClientRect().width),
        ).toBe(before);

        // With just the panel showing, its edge can reach the panel's own minimum.
        await page.keyboard.press(`${sidebarKey}+b`);
        await page.keyboard.press(`${sidebarKey}+Alt+b`);
        await expectSettled(() => sections(page).count()).toBe(0);
        await style(page);
        const edge = await sidebar
          .locator('[data-slot="sidebar-rail"]')
          .boundingBox();
        if (!edge) throw new Error("the sidebar has no resize handle");
        await page.mouse.move(
          edge.x + edge.width / 4,
          edge.y + edge.height / 2,
        );
        await page.mouse.down();
        await page.mouse.move(20, edge.y + edge.height / 2, { steps: 6 });
        await page.mouse.up();
        await still(page);
        const width = () =>
          gap.evaluate((element) => element.getBoundingClientRect().width);
        expect(await width()).toBe(SIDEBAR_MIN_WIDTH);
        await page.keyboard.press(`${sidebarKey}+Alt+b`);
        await expectSettled(() => sections(page).count()).toBe(1);
        await style(page);
        expect(await width()).toBe(SIDEBAR_MIN_WIDTH + before);
      } finally {
        await page.close();
      }
    }, 30_000);
});
