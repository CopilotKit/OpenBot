import { afterAll, beforeAll, describe, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { SKINS } from "../src/skins/registry";
import { SKIN_IDS, type SkinId } from "../src/skins/types";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { controlsTwice } from "./controls-twice";
import { still } from "./page-still";
import { drawnBox, styler } from "./page-style";
// A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts).
import { test } from "./renderer-crash";

const style = styler({ settle: "still" });

/**
 * Each skin in the new design, in the whole app in a real browser, light and dark, desktop and
 * phone width: the skin a person saved before is the one they get; it is drawn as a variant of the
 * new design's frame (never today's frame, never a half-old look); its rails show or hide as it
 * says; nothing spills off the side; the phone's tab bar is the frame's or the skin's, never both;
 * and it opens no live connection beyond what the frame opens in the default skin. In a Bot's main
 * chat and in a subthread, each skin has one head: the screen is named once, by the skin's own bar
 * where that names it or else by the conversation's head, which is one row under the bar. Settings
 * offers Appearance, the Skin picker and the conversation list's choices in every skin.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/skins-redesign.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each case is saved as skins-<skin>-<design>-<theme>-<size>.png, today's
 * design beside the new one.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "skins-redesign.fixture.tsx")],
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

let script: string;
const browsers: Browser[] = [];
const launched = new Map<string, Promise<Browser>>();

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

type Engine = "chromium" | "webkit";
type Theme = "light" | "dark";
const SIZES = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
} as const;
type Size = keyof typeof SIZES;

async function open(
  engine: Engine,
  path: string,
  theme: Theme,
  size: Size,
): Promise<Page> {
  const playwright = await import("playwright-core");
  let browser = launched.get(engine);
  if (!browser) {
    browser = (
      engine === "chromium"
        ? playwright.chromium.launch({ channel: "chromium" })
        : playwright.webkit.launch()
    ).then((one) => {
      browsers.push(one);
      return one;
    });
    launched.set(engine, browser);
  }
  const page = await (await browser).newPage({
    viewport: SIZES[size],
    colorScheme: theme,
    reducedMotion: "reduce",
    hasTouch: size === "phone",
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

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const live = (page: Page) =>
  page.evaluate(() => (window as unknown as { live: string[] }).live.length);

const skinned = SKIN_IDS.filter((id) => id !== "openbot");

describe.skipIf(!asked)("skins in the new design", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const size of ["desktop", "phone"] as const) {
        test(`${engine}, ${theme}, ${size}: each skin is a variant of the new frame, with no connection of its own`, async () => {
          // The default skin first: what the frame itself opens.
          const plain = await open(engine, "/?skin=openbot", theme, size);
          let baseline: number;
          try {
            await plain.locator(".redesign-shell").waitFor();
            await style(plain);
            baseline = await live(plain);
            await save(plain, `skins-openbot-new-${theme}-${size}`);
          } finally {
            await plain.close();
          }

          for (const id of skinned as SkinId[]) {
            const variant = SKINS[id].variant;
            const page = await open(engine, `/?skin=${id}`, theme, size);
            try {
              const shell = page.locator(
                `.redesign-shell[data-skin-variant="${id}"]`,
              );
              await shell.waitFor();
              await style(page);
              // The skin saved on the account is the one drawn, in the new design.
              expect(
                await page.evaluate(() => ({
                  redesign: "redesign" in document.documentElement.dataset,
                  skin: document.documentElement.dataset.skin,
                })),
              ).toEqual({ redesign: true, skin: id });
              // Drawn once, in the new frame: no second frame beside it.
              await expectSettled(() =>
                page.locator(".redesign-shell").count(),
              ).toBe(1);

              // The rails, as the skin says. On a phone the frame hides them either way.
              if (size === "desktop") {
                await expectSettled(() =>
                  page.locator(".bot-rail").count(),
                ).toBe(variant?.rails === "hidden" ? 0 : 1);
                await expectSettled(() =>
                  page.locator(".shell-rails-toggle:visible").count(),
                ).toBe(variant?.rails === "hidden" ? 0 : 1);
                // A skin with its own bar keeps the toggle in that bar's row, never in a page's
                // head below it (OpenDots' bar is 64px).
                if (variant?.Top && variant.rails !== "hidden") {
                  const box = await drawnBox(
                    page.locator(".shell-rails-toggle:visible").first(),
                  );
                  expect(
                    (box?.y ?? 999) + (box?.height ?? 0),
                  ).toBeLessThanOrEqual(64);
                }
              }

              // A skin drawn in a phone's column keeps to it on a wide screen.
              const column = variant?.column?.("/", { skin: id }) ?? "page";
              await expectSettled(() =>
                shell.getAttribute("data-skin-column"),
              ).toBe(column);
              if (size === "desktop" && column === "phone") {
                const main = await page
                  .locator(".shell-main")
                  .first()
                  .evaluate((element) => element.getBoundingClientRect().width);
                expect(main).toBeLessThanOrEqual(431);
              }

              // Nothing spills off the side.
              expect(
                await page.evaluate(
                  () =>
                    document.documentElement.scrollWidth <=
                    document.documentElement.clientWidth,
                ),
              ).toBe(true);

              // On a phone, one tab bar: the skin's own, or the frame's.
              if (size === "phone")
                await expectSettled(() =>
                  page.locator("[data-phone-tabs-dock]").count(),
                ).toBe(variant?.ownsPhoneTabs ? 0 : 1);

              // The frame's one live connection serves the skin: it opens none of its own.
              expect(await live(page)).toBe(baseline);
              await save(page, `skins-${id}-new-${theme}-${size}`);
            } finally {
              await page.close();
            }

            // Today's design, for the pictures side by side: the skin's own frame, untouched.
            if (shots) {
              const today = await open(
                engine,
                `/?skin=${id}&redesign=0`,
                theme,
                size,
              );
              try {
                await today.locator("#root *").first().waitFor();
                await style(today);
                await save(today, `skins-${id}-today-${theme}-${size}`);
              } finally {
                await today.close();
              }
            }
          }
        }, 240_000);
      }

  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const size of ["desktop", "phone"] as const) {
        test(`${engine}, ${theme}, ${size}: a conversation in each skin has one head`, async () => {
          // What heads each: a Bot's main chat, by the Bot; its subthread, by the subthread's title.
          const chats = [
            { id: "bot_atlas_c0", heading: "Atlas" },
            { id: "bot_atlas_c1", heading: "Atlas subthread 2" },
          ];
          const baseline = new Map<string, number>();
          for (const id of ["openbot", ...skinned] as SkinId[])
            for (const chat of chats) {
              const variant = SKINS[id].variant;
              const page = await open(
                engine,
                `/channel/${chat.id}?skin=${id}`,
                theme,
                size,
              );
              try {
                await page
                  .locator('[data-slot="conversation-header"]')
                  .first()
                  .waitFor();
                // The Bot's answer is drawn before the page is styled and measured.
                await page.getByText("Three things:").first().waitFor();
                await style(page);
                const layout = await page.evaluate((heading) => {
                  const head = document.querySelector(
                    '[data-slot="conversation-header"]',
                  );
                  const main = document.querySelector(".shell-main");
                  if (!head || !main) return null;
                  const box = head.getBoundingClientRect();
                  // Drawn, and not inside a box kept for screen readers only (1px, clipped).
                  const shown = (element: Element) => {
                    if (!element.checkVisibility({ visibilityProperty: true }))
                      return false;
                    for (
                      let at: Element | null = element;
                      at && at !== main;
                      at = at.parentElement
                    ) {
                      if (getComputedStyle(at).display === "contents") continue;
                      const rect = at.getBoundingClientRect();
                      if (rect.width <= 1 || rect.height <= 1) return false;
                    }
                    return true;
                  };
                  // The bottom of the skin's own bar and the notices over the page, if any.
                  const lane = main.querySelector(":scope > .shell-lane");
                  let chrome = box.top;
                  for (const child of main.children) {
                    if (child === lane) break;
                    if (shown(child))
                      chrome = Math.max(
                        chrome,
                        child.getBoundingClientRect().bottom,
                      );
                  }
                  // A head whose name and tools are all in the skin's bar is kept for screen
                  // readers only (head-slot.tsx): the bar is then the screen's one head.
                  const hidden = box.height <= 1;
                  const over = Math.max(box.bottom, chrome);
                  // Every place the screen's heading is written, over the transcript.
                  const named = [...main.querySelectorAll("*")].filter(
                    (element) =>
                      !element.closest('[data-slot^="message-scroller"]') &&
                      [...element.childNodes].some(
                        (node) =>
                          node.nodeType === Node.TEXT_NODE &&
                          node.textContent?.trim() === heading,
                      ) &&
                      shown(element) &&
                      element.getBoundingClientRect().top < over,
                  ).length;
                  // Where the head's own heading starts, when it shows one.
                  const starts = [
                    ...(head.firstElementChild?.querySelectorAll("*") ?? []),
                  ]
                    .filter(shown)
                    .map((element) => element.getBoundingClientRect().left);
                  return {
                    hidden,
                    top: box.top,
                    height: box.height,
                    inset: starts.length
                      ? Math.min(...starts) - box.left
                      : null,
                    chrome,
                    named,
                  };
                }, chat.heading);
                expect(layout).not.toBeNull();
                if (!layout) return;
                // The person's question, in a conversation shorter than the pane, is in full view
                // under the head: the pane doesn't open scrolled with its top under the head.
                await expectSettled(() =>
                  page.evaluate(() => {
                    const head = document
                      .querySelector('[data-slot="conversation-header"]')
                      ?.getBoundingClientRect();
                    const ask = document
                      .querySelector('[data-slot="bubble"][data-align="end"]')
                      ?.getBoundingClientRect();
                    return Boolean(head && ask && ask.top >= head.bottom - 1);
                  }),
                ).toBe(true);
                // The screen is named once: by the skin's bar where it names it, or by the head.
                expect(layout.named).toBe(1);
                // The head is one row, under the skin's bar and the notices, never drawn over them,
                // or, with its name and tools in the skin's bar, takes no room at all.
                if (!layout.hidden) {
                  expect(layout.height).toBeLessThanOrEqual(64);
                  expect(layout.top).toBeGreaterThanOrEqual(layout.chrome - 1);
                }
                // Under a skin's bar the head keeps no room for a rails toggle it never draws.
                if (variant?.Top && layout.inset !== null)
                  expect(layout.inset).toBeLessThanOrEqual(32);
                // Nothing spills off the side.
                expect(
                  await page.evaluate(
                    () =>
                      document.documentElement.scrollWidth <=
                      document.documentElement.clientWidth,
                  ),
                ).toBe(true);
                // The frame's one live connection serves the conversation in every skin.
                const count = await live(page);
                if (id === "openbot") baseline.set(chat.id, count);
                else expect(count).toBe(baseline.get(chat.id) ?? -1);
                await save(page, `convo-${id}-${chat.id}-${theme}-${size}`);
              } finally {
                await page.close();
              }
              if (shots && id !== "openbot") {
                // Today's design, for the pictures side by side.
                const today = await open(
                  engine,
                  `/channel/${chat.id}?skin=${id}&redesign=0`,
                  theme,
                  size,
                );
                try {
                  await today.getByText("Three things:").first().waitFor();
                  await style(today);
                  await save(
                    today,
                    `convo-${id}-${chat.id}-today-${theme}-${size}`,
                  );
                } finally {
                  await today.close();
                }
              }
            }
        }, 240_000);
      }

  /*
   * Every skin on Home, a Bot's main chat and Settings: one bar over the page, nothing under the
   * skin's own bars, and the Bot drawn as its one orb everywhere on the screen.
   */
  const screens = [
    { name: "home", path: "/", ready: '[data-slot="composer"]' },
    {
      name: "chat",
      path: "/channel/bot_atlas_c0",
      ready: '[data-slot="conversation-header"]',
    },
    { name: "settings", path: "/settings", ready: '[data-pref="appearance"]' },
  ] as const;
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const size of ["desktop", "phone"] as const) {
        test(`${engine}, ${theme}, ${size}: every skin on Home, chat and Settings has one bar, covers nothing and draws one orb`, async () => {
          for (const id of SKIN_IDS)
            for (const screen of screens) {
              const variant = SKINS[id].variant;
              const page = await open(
                engine,
                `${screen.path}${screen.path.includes("?") ? "&" : "?"}skin=${id}`,
                theme,
                size,
              );
              try {
                await page.locator(screen.ready).first().waitFor();
                if (screen.name === "chat")
                  await page.getByText("Three things:").first().waitFor();
                await style(page);
                // The settings list scrolled to its end, where the last row has to clear a bar.
                await page.evaluate(() => {
                  const scroller = document.querySelector(
                    '[data-slot="page-scroll"]',
                  );
                  if (scroller) scroller.scrollTop = scroller.scrollHeight;
                });
                await still(page);
                const found = await page.evaluate(
                  ({ botNames, skinTop }) => {
                    const main = document.querySelector(".shell-main");
                    if (!main) return null;
                    const shown = (element: Element) => {
                      if (
                        !element.checkVisibility({ visibilityProperty: true })
                      )
                        return false;
                      for (
                        let at: Element | null = element;
                        at && at !== document.body;
                        at = at.parentElement
                      ) {
                        if (getComputedStyle(at).display === "contents")
                          continue;
                        const rect = at.getBoundingClientRect();
                        if (rect.width <= 1 || rect.height <= 1) return false;
                      }
                      return true;
                    };
                    const lane = main.querySelector(":scope > .shell-lane");
                    const children = [...main.children];
                    const laneAt = lane ? children.indexOf(lane) : -1;
                    // The skin's bar over the page: what the frame draws before the banners.
                    const bars = skinTop
                      ? children
                          .slice(0, Math.max(laneAt, 0))
                          .filter(
                            (child) =>
                              !child.matches('[data-slot="banner-strip"]'),
                          )
                      : [];
                    const top = bars.length
                      ? {
                          contains: (element: Element) =>
                            bars.some((bar) => bar.contains(element)),
                        }
                      : null;
                    // The skin's bars at the foot: what the frame draws after the page.
                    const foot = children
                      .slice(laneAt + 1)
                      .flatMap((child) => [
                        child,
                        ...child.querySelectorAll("*"),
                      ])
                      .filter(shown)
                      .map((element) => element.getBoundingClientRect())
                      .filter((rect) => rect.height > 8);
                    const footTop = foot.length
                      ? Math.min(...foot.map((rect) => rect.top))
                      : window.innerHeight;
                    // The page's own head tools, and where each is drawn.
                    const tools = [
                      ...main.querySelectorAll(
                        '.shell-workspace, [data-head-search], [data-slot="settings-search"], .conversation-head-tools',
                      ),
                    ]
                      .filter(shown)
                      .map((element) => ({
                        // A conversation's search is one of its head's tools.
                        kind: element.closest(".conversation-head-tools")
                          ? "conversation"
                          : (element.getAttribute("aria-label") ?? ""),
                        inBar: top ? top.contains(element) : false,
                      }));
                    // Controls in the skin's bar drawn over one another (the page's tools over
                    // the Bot at the centre, say).
                    const controls = bars
                      .flatMap((bar) => [
                        ...bar.querySelectorAll("button, a[href]"),
                      ])
                      .filter(shown);
                    const overlaps: string[] = [];
                    controls.forEach((one, at) => {
                      for (const other of controls.slice(at + 1)) {
                        if (one.contains(other) || other.contains(one))
                          continue;
                        const a = one.getBoundingClientRect();
                        const b = other.getBoundingClientRect();
                        const x =
                          Math.min(a.right, b.right) - Math.max(a.left, b.left);
                        const y =
                          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                        if (x > 1 && y > 1)
                          overlaps.push(
                            `${one.getAttribute("aria-label") ?? one.textContent?.trim()} / ${other.getAttribute("aria-label") ?? other.textContent?.trim()}`,
                          );
                      }
                    });
                    // A conversation's head, when it shows: does it name the conversation?
                    const head = main.querySelector(
                      '[data-slot="conversation-header"]',
                    );
                    const headShown = head ? shown(head) : false;
                    const headNames = head
                      ? [
                          ...head.querySelectorAll(
                            '[data-slot="main-chat-heading"], [data-slot="subthread-heading"], [data-slot="conversation-title"]',
                          ),
                        ].some(shown)
                      : false;
                    const searches = [
                      ...main.querySelectorAll(
                        '[aria-label="Search OpenBot"], [aria-label="Command palette"]',
                      ),
                    ].filter(shown).length;
                    // What must clear the bars at the foot: the message box, and the last words on
                    // a settings page, scrolled to its end.
                    const composer = [
                      ...main.querySelectorAll('[data-slot="composer"]'),
                    ].find(shown);
                    const body = main.querySelector('[data-slot="page-body"]');
                    const words = body
                      ? [...body.querySelectorAll("*")].filter(
                          (element) =>
                            shown(element) &&
                            [...element.childNodes].some(
                              (node) =>
                                node.nodeType === Node.TEXT_NODE &&
                                Boolean(node.textContent?.trim()),
                            ),
                        )
                      : [];
                    const last = words
                      .map((element) => ({
                        element,
                        rect: element.getBoundingClientRect(),
                      }))
                      .sort((a, b) => b.rect.bottom - a.rect.bottom)[0];
                    const lastClear = last
                      ? (() => {
                          const x = last.rect.left + last.rect.width / 2;
                          const y = last.rect.top + last.rect.height / 2;
                          const hit = document.elementFromPoint(x, y);
                          return {
                            text: last.element.textContent?.trim() ?? "",
                            bottom: last.rect.bottom,
                            onTop: Boolean(
                              hit &&
                                (last.element.contains(hit) ||
                                  hit.contains(last.element)),
                            ),
                          };
                        })()
                      : null;
                    // Every picture of a Bot on the screen, by its name.
                    const pictures = [
                      ...document.querySelectorAll('[role="img"][aria-label]'),
                    ]
                      .filter(
                        (element) =>
                          botNames.includes(
                            element.getAttribute("aria-label") ?? "",
                          ) && shown(element),
                      )
                      .map((element) => ({
                        name: element.getAttribute("aria-label") ?? "",
                        orb: element.classList.contains("bot-orb"),
                        palette: element.getAttribute("data-palette"),
                        inBar: top ? top.contains(element) : false,
                      }));
                    // How far OpenFuse's Bot sits from the centre of the page under it.
                    const fuseBot = document.querySelector(
                      '[data-openfuse-chrome="top"] header button[aria-label$="Switch Bot"]',
                    );
                    const offCentre =
                      fuseBot && lane
                        ? (() => {
                            const bot = fuseBot.getBoundingClientRect();
                            const page = lane.getBoundingClientRect();
                            return Math.abs(
                              bot.left +
                                bot.width / 2 -
                                (page.left + page.width / 2),
                            );
                          })()
                        : null;
                    // What OpenDots' breadcrumb reads, as shown (a phone's leaves out the first crumb).
                    const crumb = document
                      .querySelector<HTMLElement>(
                        '[data-opendots-topbar] nav[aria-label="Breadcrumb"]',
                      )
                      ?.innerText.replace(/\s+/g, "");
                    return {
                      hasTop: top !== null,
                      footTop,
                      tools,
                      overlaps,
                      headShown,
                      headNames,
                      searches,
                      composerBottom: composer
                        ? composer.getBoundingClientRect().bottom
                        : null,
                      lastClear,
                      pictures,
                      offCentre,
                      crumb,
                    };
                  },
                  {
                    botNames: ["Atlas", "Juno"],
                    skinTop: Boolean(variant?.Top),
                  },
                );
                expect(found).not.toBeNull();
                if (!found) return;
                const where = `${id} ${screen.name}`;

                // ONE BAR. Under a skin's bar the page's own head tools are in the bar, never a
                // second row of them under it. A conversation's head that names the conversation
                // is a head of its own and keeps its tools (OpenDuet); a phone's bar has room
                // for a few buttons, so there a conversation's head keeps its row of tools.
                if (found.hasTop)
                  for (const tool of found.tools) {
                    if (tool.kind === "conversation" && found.headNames)
                      continue;
                    if (tool.kind === "conversation" && size === "phone")
                      continue;
                    expect(
                      `${where}: ${tool.kind} in the bar ${tool.inBar}`,
                    ).toBe(`${where}: ${tool.kind} in the bar true`);
                  }
                // A conversation's head never stands under the bar holding only buttons.
                if (found.hasTop && found.headShown && size === "desktop")
                  expect(`${where}: head names ${found.headNames}`).toBe(
                    `${where}: head names true`,
                  );
                // The bar lays itself out round the page's tools: nothing in it drawn over another.
                expect(`${where}: ${found.overlaps.join(", ")}`).toBe(
                  `${where}: `,
                );
                // One search on the screen, never the bar's and the page's side by side.
                expect(found.searches).toBeLessThanOrEqual(1);
                // Nothing offered twice between the skin's bars and the page's head: a bar's own
                // button beside the page's for the same thing (OpenDots' two computer buttons).
                expect(
                  `${where}: ${(
                    await controlsTwice(
                      page.locator(
                        '.shell-main > :not(.shell-lane), [data-slot="conversation-header"]',
                      ),
                    )
                  ).join(", ")}`,
                ).toBe(`${where}: `);
                // OpenFuse's Bot is at the centre of its bar, over the page: the page's tools sit
                // at the side and never push it over.
                if (id === "openfuse") {
                  expect(found.offCentre).not.toBeNull();
                  const off = found.offCentre ?? Number.POSITIVE_INFINITY;
                  expect(
                    `${where}: Bot ${Math.round(off)}px off centre, within 1px ${off <= 1}`,
                  ).toBe(
                    `${where}: Bot ${Math.round(off)}px off centre, within 1px true`,
                  );
                }

                // NOTHING COVERED. The message box and a settings page's last words, scrolled to
                // its end, clear whatever the skin draws at the foot.
                if (found.composerBottom !== null)
                  expect(found.composerBottom).toBeLessThanOrEqual(
                    found.footTop + 1,
                  );
                if (screen.name === "settings" && found.lastClear) {
                  expect(found.lastClear.bottom).toBeLessThanOrEqual(
                    found.footTop + 1,
                  );
                  expect(
                    `${where}: "${found.lastClear.text}" on top ${found.lastClear.onTop}`,
                  ).toBe(`${where}: "${found.lastClear.text}" on top true`);
                }

                // ONE ORB. Every picture of a Bot is its orb, and every one of the same Bot is in
                // the same finish: Atlas's is the one somebody chose for it.
                for (const picture of found.pictures)
                  expect(`${where}: ${picture.name} orb ${picture.orb}`).toBe(
                    `${where}: ${picture.name} orb true`,
                  );
                const atlas = new Set(
                  found.pictures
                    .filter((picture) => picture.name === "Atlas")
                    .map((picture) => picture.palette),
                );
                if (atlas.size) expect([...atlas]).toEqual(["cobalt"]);
                // OpenFuse's bar is headed by a Bot's orb.
                if (id === "openfuse")
                  expect(found.pictures.some((picture) => picture.inBar)).toBe(
                    true,
                  );

                // OpenDots' breadcrumb names the page it is on: Home, or Settings' page.
                if (id === "opendots" && screen.name !== "chat")
                  expect(found.crumb).toBe(
                    screen.name === "home"
                      ? "Home"
                      : size === "phone"
                        ? "General"
                        : "Settings/General",
                  );

                // Nothing spills off the side.
                expect(
                  await page.evaluate(
                    () =>
                      document.documentElement.scrollWidth <=
                      document.documentElement.clientWidth,
                  ),
                ).toBe(true);
                await save(
                  page,
                  `screens-${id}-${screen.name}-${theme}-${size}`,
                );

                // A skin's own list of Bots draws each as its orb too (OpenFuse's Bots sheet,
                // opened from the Bot at the centre), in the finish it saved: the new design's one
                // Bot look, whatever look the skin had for its own parts before.
                if (id === "openfuse" && screen.name === "home") {
                  await page
                    .getByRole("button", { name: /Switch Bot$/ })
                    .click();
                  const sheet = page.getByRole("dialog");
                  await sheet
                    .getByRole("img", { name: "Juno" })
                    .first()
                    .waitFor();
                  await style(page);
                  const listed = await sheet.evaluate((element) =>
                    [...element.querySelectorAll('[role="img"][aria-label]')]
                      .filter((picture) =>
                        ["Atlas", "Juno"].includes(
                          picture.getAttribute("aria-label") ?? "",
                        ),
                      )
                      .map((picture) => ({
                        name: picture.getAttribute("aria-label") ?? "",
                        orb: picture.classList.contains("bot-orb"),
                        palette: picture.getAttribute("data-palette"),
                      })),
                  );
                  expect(
                    [...new Set(listed.map((picture) => picture.name))].sort(),
                  ).toEqual(["Atlas", "Juno"]);
                  for (const picture of listed)
                    expect(
                      `${where} Bots: ${picture.name} orb ${picture.orb}`,
                    ).toBe(`${where} Bots: ${picture.name} orb true`);
                  expect(
                    listed.find((picture) => picture.name === "Atlas")?.palette,
                  ).toBe("cobalt");
                  await save(page, `screens-${id}-bots-${theme}-${size}`);
                }
              } finally {
                await page.close();
              }
            }
        }, 300_000);
      }

  for (const engine of engines)
    for (const size of ["desktop", "phone"] as const)
      test(`${engine}, ${size}: on reload the placeholder has the same rails as the new frame before the organization answers`, async () => {
        const page = await open(engine, "/", "dark", size);
        try {
          const composer = page.locator('[data-slot="composer"]');
          await composer.waitFor();
          // A real visit has remembered this frame. Hold the very first read on the next visit.
          await page.addInitScript(() => {
            Object.assign(window, {
              organizationsPending: new Promise<void>((resolve) => {
                window.addEventListener(
                  "release-organizations",
                  () => resolve(),
                  { once: true },
                );
              }),
            });
          });
          await page.reload({ waitUntil: "domcontentloaded" });
          await page
            .locator('[aria-busy="true"]')
            .first()
            .waitFor({ state: "attached" });
          await styler({ settle: "still", heldReads: true })(page);
          await save(page, `reload-${size}-${engine}`);
          await expectSettled(() =>
            page.locator('[data-slot="strip"]').count(),
          ).toBe(0);
          const skeleton = page.locator("[data-frame-placeholder]");
          await expectSettled(() => skeleton.count()).toBe(1);
          await expectSettled(() => skeleton.getByRole("status").count()).toBe(
            1,
          );
          await expectSettled(() =>
            skeleton.locator('[aria-busy="true"] [role=status]').count(),
          ).toBe(0);
          await expectSettled(() =>
            skeleton.locator('[data-slot="skeleton"]').count(),
          ).toBeGreaterThan(1);
          await expectSettled(() =>
            skeleton.locator("button, a[href], [tabindex]").count(),
          ).toBe(0);
          expect(
            await skeleton
              .locator('[data-slot="skeleton"]')
              .first()
              .evaluate((el) => getComputedStyle(el).animationName),
          ).toBe("none");
          const loading = await drawnBox(skeleton.locator(".shell-main"));
          const previewCorner = await skeleton
            .locator('.shell-main [data-slot="skeleton"]')
            .last()
            .evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
          await page.evaluate(() =>
            window.dispatchEvent(new Event("release-organizations")),
          );
          await composer.waitFor();
          await style(page);
          await expectSettled(() => skeleton.count()).toBe(0);
          expect(loading).toEqual(await drawnBox(page.locator(".shell-main")));
          await expectSettled(() =>
            composer.evaluate((el) => getComputedStyle(el).borderTopLeftRadius),
          ).toBe(previewCorner);
        } finally {
          await page.close();
        }
      }, 75_000);

  for (const engine of engines)
    for (const size of ["desktop", "phone"] as const)
      test(`${engine}, ${size}: notifications sit at the top of the chat and stay dismissed on reload`, async () => {
        const page = await open(engine, "/channel/bot_atlas_c0", "dark", size);
        try {
          // The HTTP fixture origin has no Push API. Offer in-page notifications, as in a
          // browser that has yet to ask for permission. Never answer a permission prompt here.
          await page.addInitScript(() => {
            Object.defineProperty(window, "Notification", {
              configurable: true,
              value: { permission: "default" },
            });
          });
          await page.reload({ waitUntil: "domcontentloaded" });
          const prompt = page.locator("[data-notify-prompt]");
          const composer = page.locator('[data-slot="composer"]');
          await composer.waitFor();
          await prompt.waitFor();
          await style(page);
          await save(page, `notification-${size}-${engine}`);
          await expectSettled(() =>
            composer.locator("[data-notify-prompt]").count(),
          ).toBe(0);
          const banner = page
            .locator('[data-slot="banner-strip"] [data-slot="top-banner"]')
            .filter({
              has: page.getByRole("button", { name: "Enable notifications" }),
            });
          await expectSettled(() => banner.count()).toBe(1);
          const box = await drawnBox(banner);
          expect(box.y).toBe(0);
          expect(box.x + box.width).toBeLessThanOrEqual(SIZES[size].width);
          const dismiss = banner.getByRole("button", {
            name: "Dismiss notifications",
          });
          if (size === "phone")
            expect((await drawnBox(dismiss)).width).toBeGreaterThanOrEqual(44);
          const enable = banner.getByRole("button", {
            name: "Enable notifications",
          });
          await enable.focus();
          await page.keyboard.press(engine === "webkit" ? "Alt+Tab" : "Tab");
          await expectSettled(() =>
            dismiss.evaluate((el) => el === document.activeElement),
          ).toBe(true);
          await save(page, `notification-focus-${size}-${engine}`);
          await expectSettled(() =>
            dismiss.evaluate((el) => {
              const style = getComputedStyle(el);
              return (
                (style.outlineStyle !== "none" &&
                  Number.parseFloat(style.outlineWidth) >= 2) ||
                style.boxShadow !== "none"
              );
            }),
          ).toBe(true);
          await page.keyboard.press("Enter");
          await prompt.waitFor({ state: "detached" });
          await expectSettled(() =>
            composer.locator('[contenteditable="true"]:focus').count(),
          ).toBe(1);
          await page.reload();
          await composer.waitFor();
          await style(page);
          await expectSettled(() => prompt.count()).toBe(0);
        } finally {
          await page.close();
        }
      }, 75_000);

  for (const engine of engines)
    for (const size of ["desktop", "phone"] as const)
      test(`${engine}, ${size}: Home has distinct named regions for navigation, notices and undo`, async () => {
        const page = await open(engine, "/", "light", size);
        try {
          await page.locator('[data-slot="composer"]').waitFor();
          await style(page);
          const regionLabels = await page
            .locator('[data-slot="toast-viewport"]')
            .evaluateAll((regions) =>
              regions.map((region) => region.getAttribute("aria-label")),
            );
          expect(regionLabels).toHaveLength(2);
          expect(regionLabels.every(Boolean)).toBe(true);
          expect(new Set(regionLabels).size).toBe(2);
          const controls = page.locator(".shell-skips a, .shell-home-billing");
          const inNav = await controls.evaluateAll((items) =>
            items
              .filter(
                (el) =>
                  el.getClientRects().length && !el.closest("nav[aria-label]"),
              )
              .map((el) => el.getAttribute("href")),
          );
          expect(inNav).toEqual([]);
        } finally {
          await page.close();
        }
      }, 60_000);

  for (const engine of engines)
    test(`${engine}: Home shows a pointer over enabled tools, keeping the editing cursor for text`, async () => {
      const page = await open(engine, "/", "dark", "desktop");
      try {
        const tools = page.locator(".shell-workspace, [data-head-search]");
        await tools.first().waitFor();
        await style(page);
        const cursors = [];
        for (const button of await tools.all()) {
          await button.hover();
          cursors.push(
            await button.evaluate((tool) => {
              const { x, y, width, height } = tool.getBoundingClientRect();
              const target = document.elementFromPoint(
                x + width / 2,
                y + height / 2,
              );
              return target && tool.contains(target)
                ? getComputedStyle(target).cursor
                : null;
            }),
          );
        }
        expect(cursors).toEqual(["pointer", "pointer"]);
        expect(
          await page
            .getByRole("textbox")
            .first()
            .evaluate((box) => getComputedStyle(box).cursor),
        ).not.toBe("pointer");
        expect(
          await page
            .locator("button:disabled, [aria-disabled=true]")
            .evaluateAll(
              (controls) =>
                controls.filter(
                  (control) => getComputedStyle(control).cursor === "pointer",
                ).length,
            ),
        ).toBe(0);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`${engine}: General offers Appearance, Skin and the conversation list in every skin`, async () => {
      for (const id of SKIN_IDS) {
        const page = await open(
          engine,
          `/settings?skin=${id}`,
          "light",
          "desktop",
        );
        try {
          const appearance = page.getByRole("group", { name: "Appearance" });
          await appearance.waitFor();
          await style(page);
          await expectSettled(() =>
            appearance.getByRole("button", { pressed: true }).count(),
          ).toBe(1);
          if (id === SKIN_IDS[0]) {
            const link = page.locator(".settings-nav-item[href]").first();
            await link.hover();
            await expectSettled(() =>
              link.evaluate((el) => {
                const { x, y, width, height } = el.getBoundingClientRect();
                const target = document.elementFromPoint(
                  x + width / 2,
                  y + height / 2,
                );
                return (
                  target &&
                  el.contains(target) &&
                  getComputedStyle(target).cursor
                );
              }),
            ).toBe("pointer");
          }
          // Every skin keeps the way back out of it, and the list's choices, beside Appearance.
          await expectSettled(() =>
            page.getByRole("combobox", { name: "Skin" }).count(),
          ).toBe(1);
          await expectSettled(() =>
            page
              .getByRole("group", { name: "Conversation list" })
              .getByRole("button", { pressed: true })
              .count(),
          ).toBe(1);
          // Compact, where everybody starts, asks no emphasis; today's preview of the old row isn't drawn.
          await expectSettled(() =>
            page
              .getByRole("combobox", { name: "Message list emphasis" })
              .count(),
          ).toBe(0);
          await expectSettled(() =>
            page.locator('[aria-label="Message list preview"]').count(),
          ).toBe(0);
          // A skin that carries the page's title in its own bar carries the one shown, never the
          // wide title and the phone's run together (OpenDuet once read "GeneralSettings").
          if (id === "openduet")
            await expectSettled(async () =>
              (
                await page
                  .locator(".shell-main > header p")
                  .first()
                  .textContent()
              )?.trim(),
            ).toBe("General");
          await save(page, `skins-${id}-appearance`);
        } finally {
          await page.close();
        }
      }
    }, 120_000);
});
