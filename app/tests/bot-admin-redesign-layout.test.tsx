import { beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked, selectedEngines } from "./browser-engines";
import { headOverlaps } from "./head-overlaps";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Bot admin in the new design holds the design's measures, light and dark, at 1440 and at a phone's
 * 390, for an organization admin (in Settings' frame, under Admin settings) and for somebody who
 * looks after Bots without being one (the folder tree in the second column).
 *
 * The design has no Bot admin of its own, so each page follows the scene it is built from:
 * - Bot admin home follows "admin" (Admin settings' list: #settingsScroll, rows, no table) and
 *   "usage" (its figures);
 * - a Bot's Overview, Connectors and Sharing follow "bot-settings" (the Bot's head and rows) in the
 *   settings page's frame, with the settings tabs (`.setTabs`) between them.
 *
 * Drawn from the app's own Bot admin frame and pages (bot-admin-screens-layout.fixture.tsx with
 * `&redesign=1`), with the server's answers in the API's shapes.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-admin-redesign-layout.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each screen is saved as bot-admin-<scene page>-<who>-<engine>-<theme>-<width>.png.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
/** Where frame-2 found a head's action pushing a Settings title out of its column. */
const MID = { width: 1024, height: 800 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

/** Each page, the fixture's view that draws it, and words it draws once its reads are in. */
const PAGES = {
  home: { view: "home", says: "Support desk" },
  overview: { view: "overview", says: "Answer from the help centre first." },
  connectors: { view: "connectors", says: "Zendesk" },
  sharing: { view: "sharing", says: "Shared with" },
} as const;
type PageName = keyof typeof PAGES;
const WHO = ["admin", "delegate"] as const;
type Who = (typeof WHO)[number];

/*
 * The design's measures (geometry.js, scene "admin", #settingsScroll; the prototype's settings
 * stylesheet for rows, the navigation and `.setTabs`).
 */
/** #settingsScroll at 1440: 376,130.4, 1064 wide, padding 8px 188px. */
const SCROLL_WIDE = { x: 376, y: 130.4, width: 1064, padding: "8px 188px" };
/** #settingsScroll on a phone: 0,54, 390 wide, padding 8px 21.25px. */
const SCROLL_PHONE = { x: 0, y: 54, width: 390 };
/** The title starts where the page's words start: 564 at 1440. 28px at 615; 20px on a phone. */
const TITLE_X = 564;
/** A row: 44px at least (48 on a phone), its title 15px at 535. */
const ROW = { minHeight: 44, phoneMinHeight: 48, size: "15px", weight: "535" };
/** Settings' navigation entry (.setNav button): 38px, 14px at 480; the tree's rows match it. */
const NAV_ENTRY = { height: 38, size: "14px", weight: "480" };
/** `.setTabs .setBtn`: 29px, 12.5px at 540; 3px in from a pale track. */
const TAB = { height: 29, size: "12.5px", weight: "540", track: "3px" };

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
}, 120_000);

/** Each engine in turn, one browser open at a time, always closed. */
async function eachBrowser(
  use: (name: string, browser: Browser) => Promise<void>,
) {
  for (const { name, type, channel } of engines) {
    const browser = await type.launch(channel ? { channel } : {});
    try {
      await use(name, browser);
    } finally {
      await browser.close();
    }
  }
}

async function open(
  browser: Browser,
  name: PageName,
  who: Who,
  theme: Theme,
  size: { width: number; height: number },
): Promise<Page> {
  const page = await browser.newPage({
    viewport: size,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  // A stated midday, so every time on the page draws the same words any hour.
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/page.js"></script></body></html>`,
      });
    if (path === "/page.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?view=${PAGES[name].view}&redesign=1&who=${who}`);
  await page
    .locator("[data-slot=page-body]")
    .getByText(PAGES[name].says)
    .first()
    .waitFor();
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({
    content: await stylesheet([...classes, "dark", "hidden", "phone:block"]),
  });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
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
        height: round(rect.height),
        size: style.fontSize,
        weight: style.fontWeight,
        padding: `${style.paddingTop} ${style.paddingRight}`,
        display: style.display,
      };
    });
}

/** Sideways scroll, or a control cut off at the window's edge, outside a box that scrolls itself. */
async function broken(page: Page) {
  return page.evaluate(() => {
    const scrollsItself = (element: Element) => {
      for (let up = element.parentElement; up; up = up.parentElement) {
        const overflow = getComputedStyle(up).overflowX;
        if (overflow === "auto" || overflow === "scroll") return true;
      }
      return false;
    };
    return {
      sideways: document.documentElement.scrollWidth > innerWidth,
      cut: [...document.querySelectorAll("[data-slot=page-body] a, button")]
        .filter((control) => {
          if (scrollsItself(control)) return false;
          const rect = control.getBoundingClientRect();
          return (
            rect.width > 0 &&
            (rect.left < -0.5 || rect.right > innerWidth + 0.5)
          );
        })
        .map((control) => control.textContent?.trim() || control.tagName),
    };
  });
}

/**
 * Every tab strip on the page, by its name (its own label, else its nav's), held to the one rule
 * every strip keeps on a phone (redesign-page.css, lib/tab-strip.ts): the strip stays inside the
 * window, the picked tab is in view as the page opens, and scrolling the strip reaches its last
 * tab. `scrolls` says whether its tabs didn't fit, so the test knows it went down the scroll path.
 */
async function strips(page: Page) {
  return page.evaluate(() => {
    const inside = (inner: DOMRect, outer: DOMRect) =>
      inner.width > 0 &&
      inner.left >= outer.left - 1 &&
      inner.right <= outer.right + 1;
    const view = new DOMRect(0, 0, innerWidth, innerHeight);
    return [...document.querySelectorAll<HTMLElement>("[role=tablist]")]
      .filter((list) => list.getAttribute("aria-orientation") !== "vertical")
      .map((list) => {
        const name =
          list.getAttribute("aria-label") ??
          list.closest("nav")?.getAttribute("aria-label") ??
          "";
        const tabs = [...list.querySelectorAll<HTMLElement>("[role=tab]")];
        const picked = list.querySelector<HTMLElement>(
          "[aria-current=page], [aria-selected=true]",
        );
        const strip = list.getBoundingClientRect();
        const seen = (tab: HTMLElement | null | undefined) =>
          !!tab &&
          inside(tab.getBoundingClientRect(), strip) &&
          inside(tab.getBoundingClientRect(), view);
        const result = {
          name,
          inWindow: inside(strip, view),
          scrolls: list.scrollWidth > list.clientWidth + 1,
          picked: seen(picked),
          last: false,
        };
        const was = list.scrollLeft;
        list.scrollLeft = list.scrollWidth;
        result.last = seen(tabs.at(-1));
        list.scrollLeft = was;
        return result;
      });
  });
}

describe.skipIf(!asked)("Bot admin in the new design", () => {
  for (const who of WHO)
    for (const theme of THEMES)
      for (const size of [WIDE, MID, PHONE])
        test(`for ${who === "admin" ? "an organization admin" : "a Bot's admin"}, ${theme}, ${size.width}px`, async () => {
          const phone = size.width === PHONE.width;
          const wide = size.width === WIDE.width;
          await eachBrowser(async (engine, browser) => {
            for (const name of Object.keys(PAGES) as PageName[]) {
              const page = await open(browser, name, who, theme, size);
              try {
                if (shots) {
                  mkdirSync(shots, { recursive: true });
                  await page.screenshot({
                    path: join(
                      shots,
                      `bot-admin-${name}-${who}-${engine}-${theme}-${size.width}.png`,
                    ),
                  });
                }
                expect({ name, ...(await broken(page)) }).toEqual({
                  name,
                  sideways: false,
                  cut: [],
                });
                // Nothing on the page says it couldn't load.
                await expectSettled(async () => ({
                  name,
                  failed: await page
                    .locator("[data-slot=page-body]")
                    .getByText(/Couldn't load|Couldn’t load/)
                    .allTextContents(),
                })).toEqual({ name, failed: [] });

                // The settings page's frame: #settingsScroll and the title. Home's head is the
                // admin scene's; a Bot's head carries its orb and Open chat, so the frame sets it.
                const scroll = await look(page, "[data-slot=page-scroll]");
                const title = await look(page, "[data-slot=page-title]");
                if (phone) {
                  expect([scroll.x, scroll.width]).toEqual([
                    SCROLL_PHONE.x,
                    SCROLL_PHONE.width,
                  ]);
                  if (name === "home") expect(scroll.y).toBe(SCROLL_PHONE.y);
                  expect(title.size).toBe("20px");
                } else {
                  expect(title.size).toBe("28px");
                  if (wide) {
                    expect(scroll.x).toBe(SCROLL_WIDE.x);
                    expect(scroll.width).toBe(SCROLL_WIDE.width);
                    expect(scroll.padding).toBe(SCROLL_WIDE.padding);
                  }
                  if (wide && name === "home") {
                    expect(scroll.y).toBeCloseTo(SCROLL_WIDE.y, 0);
                    expect(title.x).toBe(TITLE_X);
                  }
                }
                expect(title.weight).toBe("615");

                // The head, held as Settings' heads are (settings-frame-layout.test.tsx): the title
                // in the page's column, nothing over it, with Open chat and the X or without.
                expect({
                  name,
                  head: await headOverlaps(page, {
                    scope: ".redesign-page",
                    band: 150,
                    titles: "[data-slot=page-title]",
                  }),
                }).toEqual({ name, head: [] });
                // Every page in Settings' frame has its search, Bot admin's as Admin's. A Bot's page
                // closes with its X, its one way out: no Back beside it.
                await expectSettled(async () => ({
                  name,
                  search: await page
                    .getByRole("button", { name: "Search OpenBot" })
                    .count(),
                  back: await page
                    .locator(".redesign-page .settings-back:visible")
                    .count(),
                })).toEqual({
                  name,
                  search: 1,
                  back: name === "home" ? 1 : 0,
                });

                // Every row starts where the page's words start: no row drawn by another look.
                const starts = await page.evaluate(() => {
                  const body = document.querySelector("[data-slot=page-body]");
                  const left = body
                    ? Math.round(
                        body.getBoundingClientRect().left +
                          Number.parseFloat(getComputedStyle(body).paddingLeft),
                      )
                    : 0;
                  return [
                    ...document.querySelectorAll(
                      "[data-slot=page-body] .group\\/item:not(.group\\/item .group\\/item)",
                    ),
                  ]
                    .filter((row) => row.getBoundingClientRect().width > 0)
                    .map((row) => {
                      const words = row.querySelector("[data-slot=item-title]");
                      const media = row.querySelector("[data-slot=item-media]");
                      const first = (media ?? words)?.getBoundingClientRect();
                      return {
                        row: words?.textContent?.trim() ?? "",
                        slot: row.getAttribute("data-slot"),
                        off: first ? Math.round(first.left) - left : 0,
                      };
                    })
                    .filter((row) => row.off !== 0);
                });
                expect({ name, starts }).toEqual({ name, starts: [] });

                // The second column: Settings' navigation with Admin settings current for an
                // admin; the folder tree, its rows as the navigation's, for anybody else.
                if (!phone && who === "admin")
                  await expectSettled(() =>
                    page
                      .locator(
                        ".settings-nav [aria-current=page][data-section=admin]",
                      )
                      .count(),
                  ).toBe(1);
                if (!phone && who === "delegate") {
                  const column = page.locator(".bot-admin-nav");
                  await expectSettled(() =>
                    column
                      .getByRole("navigation", { name: "Bot admin" })
                      .count(),
                  ).toBe(1);
                  // An entry that isn't the current one (that one is 555 on page-active).
                  const entry = await look(
                    page,
                    ".bot-admin-nav li.bot-tree-row:not(:has([aria-current=page]))",
                  );
                  expect([entry.height, entry.size, entry.weight]).toEqual([
                    NAV_ENTRY.height,
                    NAV_ENTRY.size,
                    NAV_ENTRY.weight,
                  ]);
                }

                if (name === "home") {
                  // Every Bot is a row, not a table; the ones the reader looks after open.
                  await expectSettled(() =>
                    page.locator("[data-slot=page-body] table").count(),
                  ).toBe(0);
                  const row = await look(
                    page,
                    "[data-slot=page-body] [data-slot=item][data-bot=support]",
                  );
                  expect(row.height).toBeGreaterThanOrEqual(
                    phone ? ROW.phoneMinHeight : ROW.minHeight,
                  );
                  const rowTitle = await look(
                    page,
                    "[data-slot=page-body] [data-slot=item][data-bot=support] [data-slot=item-title]",
                  );
                  expect([rowTitle.size, rowTitle.weight]).toEqual([
                    ROW.size,
                    ROW.weight,
                  ]);
                  await expectSettled(() =>
                    page
                      .locator(
                        "[data-slot=page-body] a[data-slot=item][data-bot=support]",
                      )
                      .getAttribute("href"),
                  ).toBe("/bot-admin/support");
                  // Somebody else's private Bot is listed and opens nothing.
                  await expectSettled(async () => ({
                    links: await page
                      .locator(
                        "[data-slot=page-body] a[data-slot=item][data-bot=payroll]",
                      )
                      .count(),
                    rows: await page
                      .locator(
                        "[data-slot=page-body] [data-slot=item][data-bot=payroll]",
                      )
                      .count(),
                  })).toEqual({ links: 0, rows: 1 });
                  // An admin sees each Bot's spend, from the organization's usage.
                  if (who === "admin")
                    await expectSettled(() =>
                      page
                        .locator(
                          "[data-slot=page-body] [data-slot=item][data-bot=support] [data-cell=spend]",
                        )
                        .textContent(),
                    ).toBe("$412.50");
                  // The folder tree, with New bot here, is on the page for an admin everywhere,
                  // and for anybody else on a phone, where the second column isn't drawn.
                  const folders = await look(page, "section#folders");
                  expect({
                    who,
                    phone,
                    shown: folders.display !== "none",
                  }).toEqual({ who, phone, shown: who === "admin" || phone });
                  // An admin goes back to Admin settings.
                  if (who === "admin")
                    await expectSettled(() =>
                      page
                        .locator(".settings-back")
                        .first()
                        .getAttribute("href"),
                    ).toBe("/admin");
                } else {
                  // A Bot's page: its tabs as the settings tabs, the current one marked.
                  const tab = await look(
                    page,
                    ".bot-admin-tabs [data-slot=tabs-trigger][aria-current=page]",
                  );
                  // 12px on a phone, as the design's phone tabs (prototype line 1811).
                  expect([tab.size, tab.weight]).toEqual([
                    phone ? "12px" : TAB.size,
                    TAB.weight,
                  ]);
                  expect(tab.height).toBeGreaterThanOrEqual(
                    phone ? 38 : TAB.height,
                  );
                  const track = await look(
                    page,
                    ".bot-admin-tabs [data-slot=tabs-list]",
                  );
                  expect(track.padding).toBe(`${TAB.track} ${TAB.track}`);
                  // The track starts with the page's words. Where its tabs fit, the first is in
                  // sight; on a phone they don't, and the strip holds the phone rule instead.
                  const first = await look(
                    page,
                    ".bot-admin-tabs [data-slot=tabs-trigger]",
                  );
                  const body = await look(page, "[data-slot=page-body]");
                  expect(track.x).toBeCloseTo(
                    phone ? 21.25 : wide ? TITLE_X : body.x,
                    0,
                  );
                  if (!phone) expect(first.x).toBeCloseTo(track.x + 3, 0);
                  else
                    await expectSettled(async () => ({
                      name,
                      page: await page.evaluate(
                        () => document.documentElement.scrollWidth,
                      ),
                      strips: await strips(page),
                    })).toEqual({
                      name,
                      page: PHONE.width,
                      strips: [
                        {
                          name: "Bot pages",
                          inWindow: true,
                          scrolls: true,
                          picked: true,
                          last: true,
                        },
                      ],
                    });
                  // Its one way out: the X back to Bot admin.
                  await expectSettled(() =>
                    page
                      .getByRole("button", {
                        name: "Close this Bot and go back to Bot admin",
                      })
                      .getAttribute("href"),
                  ).toBe("/bot-admin");
                }
              } finally {
                await page.close();
              }
            }
          });
        }, 240_000);
});
