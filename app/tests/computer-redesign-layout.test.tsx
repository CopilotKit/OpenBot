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
 * The computer in the new design holds the design's measurements, in light and dark, wide and at a phone's width.
 *
 * Drawn in a real browser from the app's own components inside the real frame (computer-redesign-layout.fixture.tsx),
 * with the new design on, and reached the way a person reaches each screen: the heading's Computer button opens the
 * panel, Terminal shows the terminal, Open computer opens the screen full size. The values are the design's geometry
 * for the scenes computer, computerView, held, term and vendor, and its stylesheet where the geometry measures only
 * the frame (`.pcTabs`, `.decisionBox .choices`).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/computer-redesign-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=webkit for WebKit. With OPENBOT_APP_SHOTS=<dir> each screen is saved as
 * <scene>-<engine>-<theme>-<width>.png.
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

/** Each scene: the wheel the fixture's server reports, and what a person presses to get there. */
const SCENES = {
  // The Bot asks for the person: its card in the conversation, the panel closed.
  computer: {
    wheel: "waiting",
    panel: false,
    tab: null,
    full: false,
    windowTab: null,
  },
  // The same request, signing in to a site: the card names the site.
  vendor: {
    wheel: "waiting",
    panel: false,
    tab: null,
    full: false,
    windowTab: null,
  },
  // The panel open beside the conversation, the Bot at the wheel.
  computerView: {
    wheel: "bot",
    panel: true,
    tab: null,
    full: false,
    windowTab: null,
  },
  // The panel on its terminal.
  term: {
    wheel: "bot",
    panel: true,
    tab: "Terminal",
    full: false,
    windowTab: null,
  },
  // The person holds the wheel, the screen open full size.
  held: {
    wheel: "held",
    panel: true,
    tab: null,
    full: true,
    windowTab: null,
  },
  // The same, on the full-size window's Terminal tab.
  heldTerm: {
    wheel: "held",
    panel: true,
    tab: null,
    full: true,
    windowTab: "Terminal",
  },
  // The panel on its terminal, the computer off: one control area, no Take control, nothing about who has control.
  termOff: {
    wheel: "bot",
    panel: true,
    tab: "Terminal",
    full: false,
    windowTab: null,
    computer: "off",
  },
  // The panel on its terminal while the Bot works on it: one Take control, under the tabs.
  termInUse: {
    wheel: "bot",
    panel: true,
    tab: "Terminal",
    full: false,
    windowTab: null,
    computer: "in-use",
  },
} as const;
type Scene = keyof typeof SCENES;

/*
 * The design's geometry (geometry.js), desktop-light at 1440 by 900:
 *   computerView `#work` 950.4,0 489.6x900; `.wHead` 488.6x56, padding 0 20px 0 19px; `#workTitle` at x 970.4,
 *   15px/610.
 *   held `#computerWindow` 36,36 1368x828, radius 3px; phone 0,0 390x844. Its `.wHead` 56 tall, padding 0 20px;
 *   54 tall, 0 7px on a phone; the Bot's name 15px at 610; Screen and Terminal; Record and Close at the end.
 *   vendor `.decisionBox .choices button` 36px tall, 13px, padding 8px 13px, radius 3px, the main one at 570.
 * And its stylesheet: `.pcTabs button` 33px tall, 13px at 490, the chosen one at 565.
 */
const PANEL_WIDTH = 489.6;
const HEAD_HEIGHT = 56;
const HEAD_PADDING = "0px 20px 0px 19px";
const TITLE_INSET = 20;
const WINDOW_INSET = 36;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "computer-redesign-layout.fixture.tsx"),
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

/** Every class the page draws now, built into the app's stylesheet and added to the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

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
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  const shown = SCENES[scene];
  const { wheel, panel, tab, full, windowTab } = shown;
  const standing = "computer" in shown ? `&computer=${shown.computer}` : "";
  await page.goto(`${ORIGIN}/?wheel=${wheel}${standing}`);
  const computer = page.getByRole("button", { name: "Open computer" }).first();
  await computer.waitFor();
  await style(page);
  if (panel) {
    await page.locator(".computer-heading-button").click();
    await page.locator(".computer-panel").waitFor();
  }
  if (tab) await page.getByRole("tab", { name: tab }).click();
  if (full) {
    await page
      .locator(".computer-help")
      .getByRole("button", { name: "Open computer" })
      .click();
    await page.getByRole("dialog", { name: "The Bot's screen" }).waitFor();
  }
  if (windowTab) {
    // The full-size window's classes, built before pressing in it: unbuilt, its head is laid out off screen.
    await style(page);
    await page
      .locator(".computer-window-head")
      .getByRole("tab", { name: windowTab })
      .click();
    await page.locator(".computer-window-cover").waitFor();
  }
  // What opened since the first build draws classes of its own.
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  // What arrived once settled (the Bot's browser bar) draws classes of its own too.
  await style(page);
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
      return {
        x: Math.round(rect.x * 10) / 10,
        y: Math.round(rect.y * 10) / 10,
        right: Math.round(rect.right * 10) / 10,
        height: Math.round(rect.height * 10) / 10,
        width: Math.round(rect.width * 10) / 10,
        size: style.fontSize,
        weight: style.fontWeight,
        padding: `${style.paddingTop} ${style.paddingRight} ${style.paddingBottom} ${style.paddingLeft}`,
        radius: Number.parseFloat(style.borderTopLeftRadius),
      };
    });
}

describe.skipIf(!asked)("the computer in the new design", () => {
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
                  path: join(
                    shots,
                    `${scene}-${engine}-${theme}-${size.width}.png`,
                  ),
                });
              }
              expect(await broken(page)).toEqual({ sideways: false, cut: [] });

              if (scene === "computer" || scene === "vendor") {
                // `.decisionBox .choices button`: 36 tall (38 on a phone), 13px, 8px 13px, 3px corners.
                const main = await look(
                  page,
                  ".computer-request .computer-button[data-primary]",
                );
                expect(main.height).toBe(phone ? 38 : 36);
                expect([main.size, main.weight, main.radius]).toEqual([
                  "13px",
                  "570",
                  3,
                ]);
                if (!phone) expect(main.padding).toBe("8px 13px 8px 13px");
                // The card is at most 604 wide (`.pcRequest`), and names the site the Bot is on.
                const card = await look(page, ".computer-request");
                expect(card.width).toBeLessThanOrEqual(604);
                await expectSettled(() =>
                  page.locator(".computer-request-meta").textContent(),
                ).toContain("folio.example");
                // The card's View the computer opens the computer panel beside the conversation
                // (expand-controls-guard.test.ts); on a phone it opens a sheet of its own.
                if (scene === "computer" && !phone) {
                  await page
                    .locator(".computer-request")
                    .getByRole("button", { name: "View the computer" })
                    .click();
                  await page
                    .getByRole("complementary", { name: "Computer" })
                    .waitFor();
                }
              }

              if (scene === "termOff" || scene === "termInUse") {
                // One control area under the tabs (`.pcControl`: 56 tall at least, its line 12.5px), saying the
                // computer's state in the one word every place uses; Take control only on a running computer.
                const line = page.getByRole("status", {
                  name: "Computer state",
                });
                await expectSettled(() => line.textContent()).toBe(
                  scene === "termOff" ? "Off" : "In use",
                );
                const control = await look(page, ".computer-status");
                expect(control.height).toBeGreaterThanOrEqual(56);
                const said = await look(page, ".computer-status > span");
                expect(said.size).toBe("12.5px");
                await expectSettled(() =>
                  page
                    .locator(".computer-panel")
                    .getByRole("button", { name: /Take control/ })
                    .count(),
                ).toBe(scene === "termOff" ? 0 : 1);
                await expectSettled(() =>
                  page
                    .locator(".computer-panel")
                    .getByText(/has control/)
                    .count(),
                ).toBe(0);
                if (scene === "termOff")
                  await expectSettled(() =>
                    page
                      .getByRole("tabpanel")
                      .getByRole("button", { name: "Turn on" })
                      .count(),
                  ).toBe(1);
              }

              if (
                (scene === "computerView" ||
                  scene === "term" ||
                  scene === "termOff" ||
                  scene === "termInUse") &&
                !phone
              ) {
                // `#work`: 489.6 wide at 1440, against the window's right edge.
                const panel = await look(page, ".side-panel");
                expect(Math.abs(panel.width - PANEL_WIDTH)).toBeLessThan(1);
                expect(panel.right).toBe(size.width);
                // `.wHead`: 56 tall, 19 in and 20 from the right; `#workTitle` 20 in, 15px at 610.
                const head = await look(page, ".side-panel-head");
                expect(head.height).toBe(HEAD_HEIGHT);
                expect(head.padding).toBe(HEAD_PADDING);
                const title = await look(page, ".side-panel-title");
                expect(Math.abs(title.x - panel.x - TITLE_INSET)).toBeLessThan(
                  1.5,
                );
                expect([title.size, title.weight]).toEqual(["15px", "610"]);
                // `.pcTabs button`: 33 tall, 13px; the chosen one at 565.
                const chosen = await look(
                  page,
                  ".computer-panel [role=tab][aria-selected=true]",
                );
                expect(chosen.height).toBe(33);
                expect([chosen.size, chosen.weight]).toEqual(["13px", "565"]);
                const other = await look(
                  page,
                  ".computer-panel [role=tab][aria-selected=false]",
                );
                expect(other.weight).toBe("490");
                await expectSettled(() =>
                  page
                    .locator(".computer-panel [role=tab][aria-selected=true]")
                    .textContent(),
                ).toBe(scene === "computerView" ? "Screen" : "Terminal");
              }

              if (scene === "computerView" && !phone) {
                // The panel's Expand computer opens the Bot's screen full size, and its Close closes it
                // (expand-controls-guard.test.ts). On a phone the panel is a sheet with its own head.
                await page
                  .getByRole("complementary", { name: "Computer" })
                  .getByRole("button", { name: "Expand computer" })
                  .click();
                const screen = page.getByRole("dialog", {
                  name: "The Bot's screen",
                });
                await screen.waitFor();
                // The screen's classes, built before pressing in it: unbuilt, it sits unstyled.
                await style(page);
                await still(page);
                await page
                  .getByRole("button", { name: "Close the Bot's screen" })
                  .click();
                await screen.waitFor({ state: "detached" });
              }

              if (scene === "computerView") {
                // `#openComputer`: expanded while the panel shows the computer, and a second press closes it.
                const opener = page.locator(".computer-heading-button");
                await expectSettled(() =>
                  opener.getAttribute("aria-expanded"),
                ).toBe("true");
                await expectSettled(() =>
                  opener.getAttribute("aria-controls"),
                ).toBe("side-panel");
                // On a phone the panel is a sheet over the head, closed by its own Close.
                if (phone) return;
                await opener.click();
                await page
                  .locator(".computer-panel")
                  .waitFor({ state: "detached" });
                await expectSettled(() =>
                  opener.getAttribute("aria-expanded"),
                ).toBe("false");
              }

              if (scene === "held" || scene === "heldTerm") {
                // `#computerWindow .wHead`: 56 tall and 20px in (54 and 7px on a phone), the name 15px at 610.
                const head = await look(page, ".computer-window-head");
                expect(head.height).toBe(phone ? 54 : 56);
                expect(head.padding).toBe(
                  phone ? "0px 7px 0px 7px" : "0px 20px 0px 20px",
                );
                const who = await look(page, ".computer-window-who");
                expect([who.size, who.weight]).toEqual(["15px", "610"]);
                // Screen and Terminal, the one shown chosen; Record and Close at the end.
                const windowHead = page.locator(".computer-window-head");
                await expectSettled(() =>
                  windowHead
                    .locator("[role=tab][aria-selected=true]")
                    .textContent(),
                ).toBe(scene === "heldTerm" ? "Terminal" : "Screen");
                await expectSettled(() =>
                  windowHead.getByRole("button", { name: /^Record/ }).count(),
                ).toBe(1);
                await expectSettled(() =>
                  windowHead
                    .getByRole("button", { name: "Close the Bot's screen" })
                    .count(),
                ).toBe(1);
                // Record is in the head, not twice.
                await expectSettled(() =>
                  page.getByRole("button", { name: /^Record/ }).count(),
                ).toBe(1);
                if (scene === "heldTerm") {
                  // The terminal covers the browser under the head, never the head.
                  const cover = await look(page, ".computer-window-cover");
                  expect(cover.y).toBeGreaterThanOrEqual(
                    head.y + head.height - 0.5,
                  );
                  expect(cover.height).toBeGreaterThan(200);
                }
              }

              if (scene === "held" || scene === "heldTerm") {
                // `#computerWindow`: 36 in from every edge at 1440; the whole screen on a phone. The window keeps
                // its page's shape inside that room, so it is held to the room, not to one size.
                const room = await look(page, ".computer-window[data-live]");
                expect(room.padding).toBe(
                  phone ? "0px 0px 0px 0px" : "36px 36px 36px 36px",
                );
                const frame = await look(page, ".computer-window-frame");
                expect(frame.radius).toBe(3);
                // On a phone the window is the whole screen.
                if (phone)
                  expect([frame.width, frame.height]).toEqual([390, 844]);
                const inset = phone ? 0 : WINDOW_INSET;
                expect(frame.x).toBeGreaterThanOrEqual(inset - 0.5);
                expect(frame.y).toBeGreaterThanOrEqual(inset - 0.5);
                expect(frame.right).toBeLessThanOrEqual(
                  size.width - inset + 0.5,
                );
              }
            } finally {
              await page.close();
            }
          }, 60_000);
});
