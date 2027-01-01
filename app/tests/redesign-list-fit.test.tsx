import { afterAll, beforeAll, describe } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { styler } from "./page-style";
import { test } from "./renderer-crash";

const style = styler({ settle: "still" });

/**
 * The new design's list menus and phone title keep their words on one line, in a real browser, in
 * the whole app against the list's stand-in server (redesign-list.fixture.tsx), light and dark, at
 * 1440 and at a phone's 390:
 *
 * - The Subthreads filter (You're driving, Bots are driving, All subthreads): the design's 244px
 *   popover, each choice one line high with its count beside it. Found on the Dec 31 staging walk:
 *   the shared menu took the width of the funnel that opened it, 128px, and every label wrapped.
 * - A row's options, from the same shared menu: every item one line high.
 * - The profile menu, with the walk's long person and organization names: every item one line high
 *   and nothing cut (the walk saw "openbot-r..." and "Perso..."). * - The phone's Subthreads title ("All Bots" and its chevron): not cut, the chevron on the name's
 *   line. Found on the same walk: the phone head sized every button in it to 44px, the title's too,
 *   which drew "All Bc" with the chevron on a second line. Opened as the Subthreads tab opens it,
 *   Home sits in the head's one 54px row before the title (it had a row of its own), and the list
 *   above the tab bar ends in the design's 18px foot and 14px fade.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/redesign-list-fit.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each state is saved as fit-<what>-<theme>-<width>.png.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;
const ORIGIN = "http://openbot.test";
const ATLAS = "/bot?agent=bot_atlas";
/** The design's popover menu (`#desk.popDesk`): min(244px, 94vw). */
const POPOVER = 244;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "redesign-list.fixture.tsx")],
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
let browser: Browser | undefined;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  browser = await playwright.chromium.launch({ channel: "chromium" });
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

/** The page's clock: a weekday's midday, so no fixture time crosses into another day. */
const AT = new Date("2026-12-16T12:00:00Z");

async function open(
  path: string,
  theme: "light" | "dark",
  width: number,
  ready: string,
): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage({
    viewport: { width, height: width < 768 ? 844 : 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.clock.install({ time: AT });
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  await page.locator(ready).first().waitFor();
  await style(page);
  return page;
}

/**
 * How the open menu's items lie: each item's words one line high (their box no taller than their
 * line), not cut at their end, and a count on the same line as its label. Also the menu's width.
 */
const menuFit = (page: Page) =>
  page.evaluate(() => {
    // The open menu, or on a phone the sheet its choices come up in.
    const menu = document.querySelector<HTMLElement>(
      '[data-slot="dropdown-menu-content"], .phone-sheet',
    );
    // How many lines the words take: each text run gives a rect per line. Rects whose middles sit
    // within 8px are one line (a smaller count beside a label still shares it); icons are no words.
    // With `own`, only the element's own words, not those of an element inside it.
    const lines = (element: Element, own = false) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const middles: number[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue;
        if (own && node.parentElement !== element) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects())
          if (rect.width > 0) middles.push(rect.top + rect.height / 2);
      }
      middles.sort((one, other) => one - other);
      return middles.filter(
        (middle, index) => index === 0 || middle - middles[index - 1] > 8,
      ).length;
    };
    const items = [
      ...(menu?.querySelectorAll<HTMLElement>(
        '[role="menuitemradio"], [role="menuitem"], [data-select-driver]',
      ) ?? []),
    ];
    return {
      width: menu ? Math.round(menu.getBoundingClientRect().width) : 0,
      // A sheet sits on the bottom of the window.
      onBottom: menu
        ? Math.abs(menu.getBoundingClientRect().bottom - innerHeight) < 1
        : false,
      dialog: menu?.getAttribute("role") === "dialog",
      withinWindow: menu
        ? menu.getBoundingClientRect().right <= innerWidth + 0.5 &&
          menu.getBoundingClientRect().left >= -0.5
        : false,
      items: items.map((item) => {
        const label = item.querySelector<HTMLElement>(".driver-label") ?? item;
        const count = item.querySelector<HTMLElement>(".driver-count");
        const labelBox = label.getBoundingClientRect();
        const countBox = count?.getBoundingClientRect();
        // Each piece of text on its own: an item may stack two by design (the account menu's name
        // over its email, its organization over Switch organization), and each must keep to one line.
        // Words said only to a screen reader (1px, clipped) are not on screen, so neither wrap nor cut.
        const seen = (element: Element) =>
          element.getBoundingClientRect().width > 1;
        const units: HTMLElement[] = [];
        const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const parent = node.parentElement;
          if (
            node.textContent?.trim() &&
            parent &&
            seen(parent) &&
            !units.includes(parent)
          )
            units.push(parent);
        }
        if (!units.length) units.push(label);
        return {
          text: label.textContent?.trim().slice(0, 60),
          lines: Math.max(...units.map((unit) => lines(unit, true))),
          // A piece whose words run past its box, or an item's own label (the filter's) cut short.
          cut: [...(label === item ? [] : [label]), ...units].some(
            (unit) => unit.scrollWidth > unit.clientWidth + 0.5,
          ),
          countBeside: countBox
            ? Math.abs(
                countBox.top +
                  countBox.height / 2 -
                  (labelBox.top + labelBox.height / 2),
              ) < 2 && countBox.left >= labelBox.right - 0.5
            : null,
        };
      }),
    };
  });

describe.skipIf(!asked)(
  "the new design's list menus and phone title fit their words",
  () => {
    for (const theme of ["light", "dark"] as const)
      for (const width of [1440, 390] as const) {
        const phone = width === 390;
        test(`the Subthreads filter, ${theme}, ${width}px`, async () => {
          const page = phone
            ? await open("/?frame=phone", theme, width, "#open-subthreads")
            : await open(ATLAS, theme, width, "#topicList button[data-topic]");
          try {
            const list = phone ? "#phoneTopics" : "#topicList";
            if (phone) {
              await page.locator("#open-subthreads").click();
              await page
                .locator(`${list} button[data-topic]`)
                .first()
                .waitFor();
              await style(page);
            }
            const filter = page.locator(`${list} [data-driver-filter]`);
            await filter.hover();
            await filter.click();
            // On a phone the choices come up in a sheet from the bottom (the design's), else a menu.
            await (phone
              ? page.getByRole("dialog", { name: "Filter subthreads" })
              : page.getByRole("menuitemradio").first()
            ).waitFor();
            await style(page);
            // A count is said once known for certain: the choice shown has one, the others may not.
            await expectSettled(() =>
              page.locator(".driver-choices .driver-count").count(),
            ).toBeGreaterThan(0);
            await expectSettled(async () => {
              const fit = await menuFit(page);
              return {
                width: phone ? "sheet" : fit.width,
                onBottom: phone ? fit.onBottom && fit.dialog : null,
                withinWindow: fit.withinWindow,
                choices: fit.items.length,
                oneLine: fit.items.every((item) => item.lines === 1),
                cut: fit.items.some((item) => item.cut),
                countOffLine: fit.items.some(
                  (item) => item.countBeside === false,
                ),
              };
            }).toEqual({
              width: phone ? "sheet" : POPOVER,
              onBottom: phone ? true : null,
              withinWindow: true,
              choices: 3,
              oneLine: true,
              cut: false,
              countOffLine: false,
            });
            if (phone) {
              // Every choice is kept, the one shown ticked; choosing one closes the sheet and filters.
              await expectSettled(() =>
                page
                  .locator('[data-select-driver][aria-pressed="true"]')
                  .getAttribute("data-select-driver"),
              ).toBe("you");
              // The choices span the sheet, inside its sides, the tick at each row's end.
              await expectSettled(() =>
                page.evaluate(() => {
                  const sheet = document
                    .querySelector(".phone-sheet")
                    ?.getBoundingClientRect();
                  return [
                    ...document.querySelectorAll("[data-select-driver]"),
                  ].every((choice) => {
                    const row = choice.getBoundingClientRect();
                    const tick = choice
                      .querySelector(".driver-tick")
                      ?.getBoundingClientRect();
                    return (
                      !!sheet &&
                      !!tick &&
                      row.width >= sheet.width - 2 * 24 &&
                      row.right - tick.right <= 12
                    );
                  });
                }),
              ).toBe(true);
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(shots, `fit-filter-${theme}-${width}.png`),
                });
              }
              await page.locator('[data-select-driver="all"]').click();
              await expectSettled(async () => ({
                sheet: await page.locator(".phone-sheet").count(),
                filter: await filter.getAttribute("data-driver-filter"),
              })).toEqual({ sheet: 0, filter: "all" });
              return;
            }
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(shots, `fit-filter-${theme}-${width}.png`),
              });
            }
          } finally {
            await page.close();
          }
        }, 120_000);

        if (!phone)
          test(`a row's options, ${theme}, ${width}px`, async () => {
            const page = await open(
              ATLAS,
              theme,
              width,
              "#topicList button[data-topic]",
            );
            try {
              const row = page
                .locator('#topicList [data-bucket="recent"] [data-chat-key]')
                .first();
              await row.hover();
              await row.locator("[data-row-menu]").click();
              await page.getByRole("menuitem").first().waitFor();
              await style(page);
              await expectSettled(async () => {
                const fit = await menuFit(page);
                return {
                  width: fit.width,
                  withinWindow: fit.withinWindow,
                  oneLine: fit.items.every((item) => item.lines === 1),
                  cut: fit.items.some((item) => item.cut),
                };
              }).toEqual({
                width: POPOVER,
                withinWindow: true,
                oneLine: true,
                cut: false,
              });
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(shots, `fit-row-menu-${theme}-${width}.png`),
                });
              }
            } finally {
              await page.close();
            }
          }, 120_000);

        if (!phone)
          test(`the profile menu, ${theme}, ${width}px`, async () => {
            // The staging walk's long names: the email and organization were cut, items wrapped.
            const page = await open(
              `${ATLAS}&long=1`,
              theme,
              width,
              "#railAccount",
            );
            try {
              await page.locator("#railAccount").click();
              await page.getByRole("menuitem").first().waitFor();
              await style(page);
              await expectSettled(async () => {
                const fit = await menuFit(page);
                return {
                  withinWindow: fit.withinWindow,
                  items: fit.items.length > 3,
                  wrapped: fit.items
                    .filter((item) => item.lines !== 1)
                    .map((item) => item.text),
                  cut: fit.items
                    .filter((item) => item.cut)
                    .map((item) => item.text),
                };
              }).toEqual({
                withinWindow: true,
                items: true,
                wrapped: [],
                cut: [],
              });
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(shots, `fit-profile-${theme}-${width}.png`),
                });
              }
            } finally {
              await page.close();
            }
          }, 120_000);

        /*
         * The phone's All Bots list shows the subthreads Home's list shows on a desktop, from the
         * server's own list of them, under the same filter. Staging builds 261 and 262 showed the
         * phone's Subthreads empty beside a desktop listing five.
         */
        if (phone)
          test(`the phone's Subthreads list shows desktop's subthreads, ${theme}`, async () => {
            const keys = (page: Page, list: string) =>
              page
                .locator(`${list} [data-chat-key]`)
                .evaluateAll((rows) =>
                  rows
                    .slice(0, 6)
                    .map((row) => row.getAttribute("data-chat-key")),
                );
            const desk = await open(
              "/?served=1",
              theme,
              1440,
              "#topicList [data-chat-key]",
            );
            let desktop: (string | null)[] = [];
            try {
              await expectSettled(() => keys(desk, "#topicList")).toHaveLength(
                6,
              );
              desktop = await keys(desk, "#topicList");
            } finally {
              await desk.close();
            }
            const page = await open(
              "/?frame=phone&served=1",
              theme,
              width,
              "#open-phone-tab",
            );
            try {
              await page.locator("#open-phone-tab").click();
              await expectSettled(() => keys(page, "#phoneTopics")).toEqual(
                desktop,
              );
              // Each row names its Bot on a second line under its title, as the design's phone list
              // of every Bot does, one line each.
              await style(page);
              await expectSettled(() =>
                page
                  .locator("#phoneTopics [data-chat-key]")
                  .evaluateAll((rows) =>
                    rows.slice(0, 6).map((row) => {
                      const title = row.querySelector(".topic-title");
                      const bot = row.querySelector<HTMLElement>(".topic-bot");
                      const titleBox = title?.getBoundingClientRect();
                      const botBox = bot?.getBoundingClientRect();
                      return {
                        bot: bot?.textContent?.split(" · ")[0] ?? null,
                        under:
                          !!titleBox &&
                          !!botBox &&
                          botBox.top >= titleBox.bottom - 1,
                        oneLine:
                          !!bot &&
                          bot.scrollHeight <=
                            Math.ceil(botBox?.height ?? 0) + 1,
                      };
                    }),
                  ),
              ).toEqual(
                desktop.map((key) => ({
                  bot: key?.startsWith("bot_juno") ? "Juno" : "Atlas",
                  under: true,
                  oneLine: true,
                })),
              );
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(shots, `fit-phone-served-${theme}-${width}.png`),
                });
              }
            } finally {
              await page.close();
            }
          }, 120_000);

        // A person with no subthreads, from a server that lists them itself and one from before.
        for (const served of [true, false])
          if (phone)
            test(`the phone's empty Subthreads${served ? ", served" : ""}, ${theme}, ${width}px`, async () => {
              const page = await open(
                `/?frame=phone&empty=1${served ? "&served=1" : ""}`,
                theme,
                width,
                "#open-phone-tab",
              );
              try {
                await page.locator("#open-phone-tab").click();
                await expectSettled(() =>
                  page.evaluate(() => ({
                    empty:
                      document.querySelector(
                        "#side-panel [data-empty-list]",
                      ) !== null,
                    // What the list shows instead, and what the stand-in server left unanswered.
                    says: document
                      .querySelector("#side-panel #phoneSubthreads")
                      ?.textContent?.slice(0, 200),
                    unanswered: (window as unknown as { unanswered: string[] })
                      .unanswered,
                  })),
                ).toMatchObject({ empty: true });
                await style(page);
                // The design's empty list: its words centred a sixth of the way down, New Subthread
                // under them, and no filter with nothing to filter.
                const empty = () =>
                  page.evaluate(() => {
                    const box = document.querySelector<HTMLElement>(
                      "#side-panel [data-empty-list]",
                    );
                    const body = document.querySelector<HTMLElement>(
                      "#side-panel .side-panel-body",
                    );
                    if (!box || !body) return null;
                    const shown = box.getBoundingClientRect();
                    const within = body.getBoundingClientRect();
                    return {
                      centred:
                        getComputedStyle(box).textAlign === "center" &&
                        Math.abs(
                          shown.left +
                            shown.width / 2 -
                            (within.left + within.width / 2),
                        ) < 2,
                      words: box.querySelector("p")?.textContent,
                      startsOne:
                        box.querySelector("[data-empty-new-subthread]") !==
                        null,
                      filter:
                        document.querySelector(
                          "#side-panel [data-driver-filter]",
                        ) !== null,
                    };
                  });
                await expectSettled(empty).toEqual({
                  centred: true,
                  words: "No subthreads yet.",
                  startsOne: true,
                  filter: false,
                });
                if (shots) {
                  mkdirSync(shots, { recursive: true });
                  await page.screenshot({
                    path: join(
                      shots,
                      `fit-phone-empty${served ? "-served" : ""}-${theme}-${width}.png`,
                    ),
                  });
                }
              } finally {
                await page.close();
              }
            }, 120_000);

        /*
         * Bots drive every subthread, so You're driving leaves nothing: the same words and the same
         * way to them on a phone and a computer (listEmptyState), and choosing it lists them.
         */
        test(`a filter that leaves nothing shows the way to what it hides, ${theme}, ${width}px`, async () => {
          const page = phone
            ? await open(
                "/?frame=phone&served=1&botsonly=1",
                theme,
                width,
                "#open-phone-tab",
              )
            : await open(
                "/?served=1&botsonly=1",
                theme,
                width,
                "#topicList [data-filter-empty]",
              );
          const list = phone ? "#phoneTopics" : "#topicList";
          try {
            if (phone) await page.locator("#open-phone-tab").click();
            const state = () =>
              page.evaluate((selector) => {
                const root = document.querySelector(selector);
                const show = root?.querySelector<HTMLElement>(
                  "[data-filter-empty] [data-show-driver]",
                );
                const box = show?.getBoundingClientRect();
                return {
                  filtered:
                    root
                      ?.querySelector("[data-filter-empty]")
                      ?.getAttribute("data-filter-empty") ?? null,
                  show: show?.getAttribute("data-show-driver") ?? null,
                  // One line, inside the list.
                  oneLine: show
                    ? show.scrollHeight <= show.clientHeight + 1
                    : null,
                  within:
                    !!box &&
                    !!root &&
                    box.right <= root.getBoundingClientRect().right + 0.5,
                  rows: root?.querySelectorAll(
                    '[data-section="recent"] [data-chat-key]',
                  ).length,
                  // The filter stays, to choose again.
                  filter: root?.querySelector("[data-driver-filter]") != null,
                };
              }, list);
            await expectSettled(state).toMatchObject({
              filtered: "you",
              show: "bot",
              oneLine: true,
              within: true,
              rows: 0,
              filter: true,
            });
            await style(page);
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(shots, `fit-filter-empty-${theme}-${width}.png`),
              });
            }
            await page.locator(`${list} [data-show-driver]`).click();
            await expectSettled(
              async () => (await state()).rows,
            ).toBeGreaterThan(0);
          } finally {
            await page.close();
          }
        }, 120_000);

        if (phone)
          test(`the phone's Subthreads title, ${theme}, ${width}px`, async () => {
            const page = await open(
              "/?frame=phone",
              theme,
              width,
              "#open-subthreads",
            );
            try {
              // Opened as the Subthreads tab opens it: the shell's Home at its head, the tab bar at its foot.
              await page.locator("#open-phone-tab").click();
              await page
                .locator("#phoneTopics button[data-topic]")
                .first()
                .waitFor();
              await style(page);
              const fit = () =>
                page.evaluate(() => {
                  const title = document.querySelector<HTMLElement>(
                    "#side-panel [data-choose-scope]",
                  );
                  const name = title?.querySelector<HTMLElement>("span");
                  const chevron = title?.querySelector<SVGElement>("svg");
                  const head = document.querySelector<HTMLElement>(
                    "#side-panel .side-panel-head",
                  );
                  const home = document.querySelector<HTMLElement>(
                    "#side-panel [data-phone-home]",
                  );
                  const body = document.querySelector<HTMLElement>(
                    "#side-panel .side-panel-body",
                  );
                  if (!title || !name || !chevron || !head || !home || !body)
                    return null;
                  const nameBox = name.getBoundingClientRect();
                  const chevronBox = chevron.getBoundingClientRect();
                  const headBox = head.getBoundingClientRect();
                  const homeBox = home.getBoundingClientRect();
                  const middle = (box: DOMRect) => box.top + box.height / 2;
                  const bodyStyle = getComputedStyle(body);
                  return {
                    name: name.textContent,
                    cut:
                      title.scrollWidth > title.clientWidth + 0.5 ||
                      name.scrollWidth > name.clientWidth + 0.5,
                    chevronOnNameLine:
                      Math.abs(middle(chevronBox) - middle(nameBox)) < 2 &&
                      chevronBox.left >= nameBox.right - 0.5,
                    inHead:
                      nameBox.left >= headBox.left &&
                      chevronBox.right <= headBox.right,
                    // Home is in the head's one row, before the title, not a row of its own.
                    homeInRow:
                      head.contains(home) &&
                      Math.abs(middle(homeBox) - middle(nameBox)) < 2 &&
                      homeBox.right <= nameBox.left,
                    // The design's phone list bar: 54 tall.
                    headHeight: Math.round(headBox.height),
                    // The scroller above the tab bar: an 18px foot, its last 14px fading.
                    foot: bodyStyle.paddingBottom,
                    fades: (
                      bodyStyle.maskImage ||
                      bodyStyle.getPropertyValue("-webkit-mask-image")
                    ).includes("14px"),
                  };
                });
              await expectSettled(fit).toEqual({
                name: "All Bots",
                cut: false,
                chevronOnNameLine: true,
                inHead: true,
                homeInRow: true,
                headHeight: 54,
                foot: "18px",
                fades: true,
              });
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(shots, `fit-phone-title-${theme}-${width}.png`),
                });
              }
            } finally {
              await page.close();
            }
          }, 120_000);
      }
  },
);
