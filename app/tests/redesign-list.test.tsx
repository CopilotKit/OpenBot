import { afterAll, beforeAll, describe, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { style } from "./page-style";
import { test } from "./renderer-crash";

/**
 * The new design's subthread list, in the whole app on its real routes, against a stand-in server
 * that keeps personal order (redesign-list.fixture.tsx), in a real Chromium and WebKit:
 *
 * - A Bot's list is drawn where the design measures it: its main chat, Bot details, New Subthread,
 *   the section headings and the rows (light and dark, desktop and phone, with screenshots when
 *   OPENBOT_APP_SHOTS names a folder).
 * - Pinned and Subthreads, and the driver filter, which reads the list again with the driver asked
 *   for and says how many are shown. A folded section stays folded after a reload.
 * - Subthreads draws only the rows in sight, and reads the next page as its end comes near.
 * - Archive takes a row out and offers Undo, which waits while pointed at, and Cmd/Ctrl+Z takes it.
 * - A pin moves with Alt+Arrow (focus stays on it, and its new place is said) and by dragging;
 *   Escape puts a drag back.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/redesign-list.test.tsx
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const ORIGIN = "http://openbot.test";
const ATLAS = "/bot?agent=bot_atlas";
const JUNO = "/bot?agent=bot_juno";
const PINS = ["bot_atlas_c100", "bot_atlas_c102", "bot_atlas_c104"];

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
const browsers: Browser[] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

/** The page's clock: a weekday's midday, so no fixture time crosses into another day. */
const AT = new Date("2026-12-16T12:00:00Z");

const launched = new Map<string, Promise<Browser>>();
type Engine = "chromium" | "webkit";
type Theme = "light" | "dark";

async function open(
  engine: Engine,
  path: string,
  theme: Theme = "light",
  width = 1440,
  ready = "#topicList button[data-topic]",
): Promise<Page> {
  const playwright = await import("playwright-core");
  let browser = launched.get(engine);
  if (!browser) {
    browser = (
      engine === "chromium"
        ? playwright.chromium.launch({ channel: "chromium" })
        : playwright.webkit.launch()
    ).then((launchedBrowser) => {
      browsers.push(launchedBrowser);
      return launchedBrowser;
    });
    launched.set(engine, browser);
  }
  const page = await (await browser).newPage({
    viewport: { width, height: width < 768 ? 844 : 900 },
    colorScheme: theme,
  });
  page.on("pageerror", (error) => console.error(error));
  // The fixture's times are counted from now: a stated midday, so "today" and "yesterday" hold any hour.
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
  await still(page);
  return page;
}

type Write = { method: string; path: string; body: unknown };
const writes = (page: Page) =>
  page.evaluate(() => (window as unknown as { writes: Write[] }).writes);
const reads = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { reads: Record<string, string>[] }).reads,
  );
const said = (page: Page) =>
  page.evaluate(
    () =>
      document.querySelector("[data-shell-announcer]")?.textContent?.trim() ??
      "",
  );
/** The rows of one section, in the order drawn, by their subthread ids. */
const rowsOf = (page: Page, bucket: string) =>
  page.evaluate(
    (name) =>
      [
        ...document.querySelectorAll<HTMLElement>(
          `#topicList [data-bucket="${name}"] [data-chat-key]`,
        ),
      ]
        .sort(
          (one, other) =>
            one.getBoundingClientRect().top - other.getBoundingClientRect().top,
        )
        .map((row) => row.dataset.chatKey),
    bucket,
  );
const pinnedButton = (page: Page, id: string) =>
  page.locator(`#topicList [data-bucket="pinned"] button[data-ref="${id}"]`);

/**
 * On a phone the rails open over the page. The frame's own button for that is still to come on this
 * branch (rails-toggle.tsx draws nothing yet), so the rails are opened as that button will open them:
 * the frame marked open, over the page.
 */
async function openRails(page: Page) {
  const toggle = page.getByRole("button", { name: /sidebar|navigation/i });
  // at once: the frame's button is either drawn by now or not built yet.
  if ((await toggle.count()) > 0) await toggle.first().click();
  else
    await page.evaluate(() => {
      document
        .querySelector<HTMLElement>(".redesign-shell")
        ?.setAttribute("data-rails", "open");
      document
        .querySelector<HTMLElement>(".shell-rails")
        ?.setAttribute("data-overlay", "");
    });
  await style(page);
  await still(page);
}

const box = async (page: Page, selector: string) => {
  const found = await steadyBox(page.locator(selector).first());
  if (!found) throw new Error(`${selector} is not drawn`);
  return {
    x: Math.round(found.x),
    y: Math.round(found.y),
    width: Math.round(found.width),
    height: Math.round(found.height),
  };
};

describe.skipIf(!asked)("the new design's subthread list", () => {
  for (const engine of ["chromium", "webkit"] as const) {
    for (const theme of ["light", "dark"] as const)
      for (const width of [1440, 390] as const)
        test(`a Bot's list is where the design draws it, in ${engine}, ${theme}, ${width}px`, async () => {
          const page = await open(engine, ATLAS, theme, width);
          try {
            if (width < 768) await openRails(page);
            // The Bot's main chat is the page open, so its row says so.
            await expectSettled(() =>
              page.locator("#botConversation").getAttribute("aria-current"),
            ).toBe("page");
            // Filled in its Bot's own selected colour (its finish), not the list's plain one.
            // Found on Dec 31: the fill was resolved once for the whole list and every row inherited
            // the colour outside any finish.
            const fills = await page.evaluate(() => {
              const fill = (host: Element | null) => {
                const probe = document.createElement("span");
                probe.style.background = "var(--bot-selected)";
                host?.append(probe);
                const color = getComputedStyle(probe).backgroundColor;
                probe.remove();
                return color;
              };
              const chat = document.getElementById("botConversation");
              return {
                drawn: chat ? getComputedStyle(chat).backgroundColor : "",
                finish: fill(document.getElementById("returnRow")),
                plain: fill(document.getElementById("chatListRail")),
                named: document
                  .getElementById("returnRow")
                  ?.getAttribute("data-finish"),
              };
            });
            expect(fills.named).toBeTruthy();
            expect(fills.drawn).toBe(fills.finish);
            expect(fills.drawn).not.toBe(fills.plain);
            const row = await box(page, "#topicList button[data-topic]");
            // A finger's 44px target in the phone layout (the design's `tap`), 36px elsewhere.
            expect(row.height).toBe(width < 768 ? 44 : 36);
            // The drawn-on-demand rows sit one under the next, 2px apart, whatever their height.
            // Found on Dec 31: placed at a fixed 36px, the phone's 44px rows overlapped.
            const steps = await page.evaluate(() => {
              const tops = [
                ...document.querySelectorAll<HTMLElement>(
                  '#topicList [data-bucket="recent"] button[data-topic]',
                ),
              ]
                .slice(0, 4)
                .map((one) => one.getBoundingClientRect());
              return tops
                .slice(1)
                .map((one, index) =>
                  Math.round(one.top - (tops[index]?.bottom ?? 0)),
                );
            });
            expect(steps).toEqual([2, 2, 2]);
            if (width >= 768) {
              // Measured from the list's own left edge: the design draws it at 66, after the Bot rail.
              const list = await box(page, "#chatListRail");
              expect(list.width).toBe(310);
              const at = <Placed extends { x: number }>(
                one: Placed,
              ): Placed => ({
                ...one,
                x: one.x - list.x,
              });
              expect(at(await box(page, "#botConversation"))).toEqual({
                x: 9,
                y: 8,
                width: 251,
                height: 40,
              });
              expect(at(await box(page, "#railDetails"))).toEqual({
                x: 265,
                y: 10,
                width: 36,
                height: 36,
              });
              expect(at(await box(page, "#newTopic"))).toEqual({
                x: 9,
                y: 56,
                width: 292,
                height: 36,
              });
              expect(await box(page, "#topicList .listTitle")).toMatchObject({
                y: 103,
                height: 44,
              });
              expect({ ...at(row), width: row.width }).toEqual({
                x: 9,
                y: 147,
                width: 292,
                height: 36,
              });
            }
            if (shots && engine === "chromium") {
              const dir = join(shots);
              mkdirSync(dir, { recursive: true });
              await page.screenshot({
                path: join(dir, `list-bot-${theme}-${width}.png`),
              });
              const home = await open(engine, "/", theme, width);
              try {
                if (width < 768) await openRails(home);
                await home.screenshot({
                  path: join(dir, `list-home-${theme}-${width}.png`),
                });
              } finally {
                await home.close();
              }
            }
          } finally {
            await page.close();
          }
        }, 120_000);

    test(`sections fold and stay folded, and the filter reads the driver asked for, in ${engine}`, async () => {
      const page = await open(engine, ATLAS);
      try {
        await expectSettled(() => rowsOf(page, "pinned")).toEqual(PINS);
        // The list is read for this Bot, not archived, driven by the person (the default).
        expect(await reads(page)).toContainEqual(
          expect.objectContaining({
            botId: "bot_atlas",
            archived: "false",
            driver: "person",
          }),
        );
        const recent = await rowsOf(page, "recent");
        expect(recent.length).toBeGreaterThan(0);

        // Bots are driving: read again with driver=bot, and only those rows drawn.
        const filter = page.locator("#topicList [data-driver-filter]");
        await filter.hover();
        await filter.click();
        await page.getByRole("menuitemradio").nth(1).click();
        await expectSettled(() => reads(page)).toContainEqual(
          expect.objectContaining({ botId: "bot_atlas", driver: "bot" }),
        );
        await expectSettled(() =>
          page.evaluate(() => [
            ...new Set(
              [
                ...document.querySelectorAll<HTMLElement>(
                  '#topicList [data-bucket="recent"] button[data-topic]',
                ),
              ].map((row) => row.dataset.driver),
            ),
          ]),
        ).toEqual(["bot"]);
        await expectSettled(() => said(page)).toMatch(/subthreads? shown$/);

        // All subthreads: read with no driver at all.
        await filter.hover();
        await filter.click();
        await page.getByRole("menuitemradio").nth(2).click();
        await expectSettled(() => reads(page)).toContainEqual({
          botId: "bot_atlas",
          archived: "false",
          limit: "50",
        });

        // Pinned folds: its rows are out of reach, and stay folded after a reload.
        const heading = page.locator(
          '#topicList [data-section="pinned"] [data-toggle-section]',
        );
        await heading.click();
        await expectSettled(() => heading.getAttribute("aria-expanded")).toBe(
          "false",
        );
        await expectSettled(() =>
          page.evaluate(
            () =>
              document.querySelector<HTMLElement>(
                '#topicList [data-bucket="pinned"]',
              )?.inert,
          ),
        ).toBe(true);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.locator("#topicList button[data-topic]").first().waitFor();
        await expectSettled(() =>
          page
            .locator('#topicList [data-section="pinned"] [data-toggle-section]')
            .getAttribute("aria-expanded"),
        ).toBe("false");
        // The filter chosen is kept for this Bot too.
        await expectSettled(() => reads(page)).toContainEqual({
          botId: "bot_atlas",
          archived: "false",
          limit: "50",
        });
      } finally {
        await page.close();
      }
    }, 120_000);

    /*
     * Home's list from the server's own list of subthreads (getDeployment `subthreadList`): every
     * Bot's, read with `subthreads`, and the filter's counts from its first page, the list not yet
     * read to its end. Found 1 Jan 2027: Home drew its list from the conversation list, which holds no
     * main chat's subthreads and no Bot's handed-out work, and counted only once every page was read.
     */
    for (const theme of ["light", "dark"] as const)
      for (const width of [1440, 390] as const)
        test(`Home lists every Bot's subthreads with each choice's count before the list is read to its end, in ${engine}, ${theme}, ${width}px`, async () => {
          const page = await open(engine, "/?served=1", theme, width);
          try {
            if (width < 768) await openRails(page);
            await expectSettled(async () =>
              (await reads(page)).some(
                (query) => query.subthreads === "true" && !query.botId,
              ),
            ).toBe(true);
            // Both Bots' subthreads, the person's own by default.
            await expectSettled(() =>
              page.evaluate(() =>
                [
                  ...new Set(
                    [
                      ...document.querySelectorAll<HTMLElement>(
                        "#topicList button[data-topic]",
                      ),
                    ].map((row) => row.dataset.ref?.split("_c")[0]),
                  ),
                ].sort(),
              ),
            ).toEqual(["bot_atlas", "bot_juno"]);
            const filter = page.locator("#topicList [data-driver-filter]");
            await filter.hover();
            await filter.click();
            await expectSettled(() =>
              page.evaluate(() =>
                [
                  ...document.querySelectorAll<HTMLElement>(
                    '[role="menuitemradio"]',
                  ),
                ].map((item) => [
                  item.querySelector(".driver-label")?.textContent,
                  item.querySelector(".driver-count")?.textContent ?? null,
                ]),
              ),
            ).toEqual([
              ["You're driving", "35"],
              ["Bots are driving", "32"],
              ["All subthreads", "67"],
            ]);
            // Said before its second page was read.
            expect(
              (await reads(page)).filter(
                (query) => query.subthreads === "true" && query.cursor,
              ),
            ).toEqual([]);
            await still(page);
            if (shots && engine === "chromium") {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(shots, `home-served-filter-${theme}-${width}.png`),
              });
            }
            await page.keyboard.press("Escape");
            await still(page);
            if (shots && engine === "chromium")
              await page.screenshot({
                path: join(shots, `home-served-${theme}-${width}.png`),
              });
          } finally {
            await page.close();
          }
        }, 120_000);

    for (const bucket of ["pinned", "review"] as const)
      test(`a complete page of ${bucket} rows still reaches older subthreads, in ${engine}`, async () => {
        const page = await open(engine, `${ATLAS}&served=1&pages=${bucket}`);
        try {
          expect(await rowsOf(page, bucket)).toHaveLength(50);
          expect((await reads(page)).some((q) => q.cursor)).toBe(false);
          await page.locator("#topicList").evaluate((list) => {
            list.scrollTop = list.scrollHeight;
          });
          await expectSettled(() => rowsOf(page, "recent")).toContain(
            "bot_atlas_c50",
          );
          expect(
            (await reads(page)).filter((q) => q.cursor).map((q) => q.cursor),
          ).toEqual(["50"]);
        } finally {
          await page.close();
        }
      }, 120_000);

    test(`All Bots names the subthread, Bot and request shown on its two lines, in ${engine}`, async () => {
      // The conversation itself asks for approval. Its Inbox entry is not loaded.
      const page = await open(
        engine,
        "/?frame=phone&served=1&pages=review",
        "dark",
        390,
        "#open-phone-rows",
      );
      try {
        await page.locator("#open-phone-rows").click();
        const review = page.locator('#phoneTopics [data-bucket="review"]');
        const row = review.locator('[data-ref="bot_atlas_c0"]');
        await row.waitFor();
        await still(page);
        const title = await row.locator(".topic-title").innerText();
        const detail = await row.locator(".topic-bot").innerText();
        // A speech command must find two separate words where the visual line breaks.
        const spoken = await row.locator(".topic-text").textContent();
        expect(spoken).toBe(`${title} ${detail}`);
        await expectSettled(() => row.getAttribute("data-state-key")).toBe(
          "approval",
        );
        const request = await row.locator(".row-flag").getAttribute("title");
        expect(detail).toBe(`Atlas · ${request}`);
        await review
          .getByRole("button", { name: `${title}, ${detail}`, exact: true })
          .waitFor();
      } finally {
        await page.close();
      }
    }, 120_000);

    for (const width of [1440, 390] as const)
      test(`50 pins and 950 waiting subthreads stay reachable without drawing them all, ${width}px in ${engine}`, async () => {
        const phone = width === 390;
        const host = phone ? "#phoneTopics" : "#topicList";
        const page = await open(
          engine,
          `${phone ? "/?frame=phone" : ATLAS}&served=1&pages=full`,
          phone ? "dark" : "light",
          width,
          phone ? "#open-phone-rows" : undefined,
        );
        try {
          if (phone) await page.locator("#open-phone-rows").click();
          const list = page
            .getByRole("navigation", { name: "Subthreads", exact: true })
            .locator(host);
          const pins = list.getByRole("group", { name: "Pinned", exact: true });
          const review = list.getByRole("group", {
            name: "For review",
            exact: true,
          });
          const topics = review.locator("button[data-topic]");
          await pins.locator("button[data-topic]").last().waitFor();
          await still(page);
          await expectSettled(() =>
            pins.locator("button[data-topic]").count(),
          ).toBe(50);
          // Twenty server pages. Each scroll to the end has to reach the next page, even when the
          // first is all pins and every subsequent page contains requests for review.
          const held = review.locator('[data-ref="bot_atlas_c75"]');
          for (let i = 1; i < 20; i++) {
            // The next page sorts before this row. Keep its focus as a short review becomes long.
            if (i === 2) {
              await held.focus();
              await still(page);
            }
            await list.evaluate((el) => {
              el.scrollTop = el.scrollHeight;
            });
            // Measuring a new window can change the scroll height before the next page arrives.
            await expectSettled(() =>
              review.getByRole("listitem").last().getAttribute("aria-posinset"),
            ).toBe(String(i * 50));
            await still(page);
            if (i === 2) {
              await expectSettled(() =>
                page.evaluate(() => {
                  const active = document.activeElement;
                  const item = active?.closest("li");
                  return [
                    active?.getAttribute("data-ref"),
                    item?.getAttribute("aria-posinset"),
                    item?.getAttribute("aria-setsize"),
                  ];
                }),
              ).toEqual(["bot_atlas_c75", "76", "-1"]);
            }
          }
          const last = review.getByRole("button", {
            name: /^Atlas subthread 999(,|$)/,
          });
          await last.waitFor();
          await list.evaluate((el) => {
            el.scrollTop = el.scrollHeight;
          });
          await still(page);
          expect(
            (await reads(page))
              .filter((q) => q.subthreads === "true" && q.cursor)
              .map((q) => q.cursor),
          ).toEqual(Array.from({ length: 19 }, (_, i) => String((i + 1) * 50)));
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(shots, `review-end-${width}-${engine}.png`),
            });
          }
          await expectSettled(() => topics.count()).toBeLessThan(70);
          expect(
            await last.evaluate((el) => {
              const box = el.getBoundingClientRect();
              const list = el
                .closest("[data-scroll-root]")
                ?.getBoundingClientRect();
              return list && box.top >= list.top && box.bottom <= list.bottom;
            }),
          ).toBe(true);
          await review
            .getByRole("listitem")
            .and(page.locator('[aria-posinset="950"][aria-setsize="950"]'))
            .getByRole("button", { name: /^Atlas subthread 999(,|$)/ })
            .waitFor();
          await last.focus();
          await list.evaluate((el) => {
            el.scrollTop = 0;
          });
          await still(page);
          // The far end is still focused. Shift+Tab must reach its neighbour, not the visible page.
          await page.keyboard.press(
            engine === "webkit" ? "Shift+Alt+Tab" : "Shift+Tab",
          );
          await expectSettled(() =>
            page.evaluate(() =>
              document.activeElement
                ?.closest("[data-chat-key]")
                ?.getAttribute("data-chat-key"),
            ),
          ).toBe("bot_atlas_c998");
          await expectSettled(() => topics.count()).toBeLessThan(70);

          // The pin limit belongs to the whole organization. Keep its full order and shortcuts.
          const first = pins.locator('[data-ref="bot_atlas_c0"]');
          await first.press("Alt+ArrowDown");
          await expectSettled(() => said(page)).toBe(
            "Atlas subthread 0, pinned position 2 of 50",
          );
          await expectSettled(() =>
            first.evaluate((el) => el === document.activeElement),
          ).toBe(true);
          await expectSettled(() =>
            pins.locator("button[data-topic]").nth(1).getAttribute("data-ref"),
          ).toBe("bot_atlas_c0");

          // Move that pin across several screens while the long review is still present.
          await first.evaluate((el) => el.scrollIntoView({ block: "center" }));
          const grip = await box(
            page,
            `${host} [data-chat-key="bot_atlas_c0"] .pin-grip`,
          );
          const x = grip.x + grip.width / 2;
          const y = grip.y + grip.height / 2;
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x, y + 14, { steps: 3 });
          await pins.locator("[data-lifting]").waitFor();
          await pins
            .locator('[data-ref="bot_atlas_c40"]')
            .evaluate((el) => el.scrollIntoView({ block: "center" }));
          const target = await box(page, `${host} [data-ref="bot_atlas_c40"]`);
          await page.mouse.move(x, target.y + target.height / 2, { steps: 6 });
          await page.mouse.up();
          await expectSettled(() =>
            pins.locator("button[data-topic]").nth(40).getAttribute("data-ref"),
          ).toBe("bot_atlas_c0");
          expect(
            (await writes(page))
              .filter((write) => write.method === "PUT")
              .map((write) => write.body),
          ).toEqual([{ after: "bot_atlas_c1" }, { after: "bot_atlas_c40" }]);

          // A pinned question returns below all 50 approvals. Follow it beyond the visible rows.
          await pins.locator('[data-ref="bot_atlas_c19"]').press("Shift+F10");
          await page.locator('[data-action="pin"]').press("Enter");
          await expectSettled(() =>
            pins.locator("button[data-topic]").count(),
          ).toBe(49);
          await still(page);
          await review
            .getByRole("listitem")
            .and(page.locator('[aria-posinset="51"]'))
            .locator('[data-ref="bot_atlas_c19"]:focus')
            .waitFor();
        } finally {
          await page.close();
        }
      }, 120_000);

    test(`two hidden pages leave the person in control of loading more, in ${engine}`, async () => {
      const page = await open(
        engine,
        "/?pages=hidden",
        "light",
        1440,
        "#topicList [data-driver-filter]",
      );
      try {
        const cursors = async () =>
          (await reads(page)).filter((q) => q.cursor).map((q) => q.cursor);
        await expectSettled(cursors).toEqual(["50"]);
        await still(page);
        expect(await cursors()).toEqual(["50"]);
        await page
          .getByRole("button", { name: "Load older subthreads" })
          .press("Enter");
        await expectSettled(() => rowsOf(page, "recent")).toContain(
          "bot_atlas_c100",
        );
        await page
          .locator('#topicList [data-ref="bot_atlas_c100"]:focus')
          .waitFor();
        expect(await cursors()).toEqual(["50", "100"]);
        await expectSettled(() =>
          page
            .locator("#topicList [data-driver-filter]")
            .getAttribute("data-driver-filter"),
        ).toBe("you");
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`Tab at a slow page boundary continues at the next subthread when it arrives, in ${engine}`, async () => {
      const page = await open(engine, `${ATLAS}&served=1&pages=held`);
      try {
        const list = page.locator("#topicList");
        await list.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        const pager = list.locator('button[aria-busy="true"]');
        await pager.waitFor();
        await list
          .locator('[data-chat-key="bot_atlas_c49"] [data-row-pin]')
          .focus();
        await page.keyboard.press(engine === "webkit" ? "Alt+Tab" : "Tab");
        // The server is holding page two. Tab must land on the pager and stay in the list.
        await expectSettled(() =>
          pager.evaluate((button) => button === document.activeElement),
        ).toBe(true);
        await page.evaluate(() =>
          (window as unknown as { releasePage: () => void }).releasePage(),
        );
        await list.locator('[data-ref="bot_atlas_c50"]:focus').waitFor();
      } finally {
        await page.close();
      }
    }, 120_000);

    for (const response of ["repeated", "error"] as const)
      test(`the ${response} cursor response stops automatic paging, in ${engine}`, async () => {
        const page = await open(engine, `${ATLAS}&served=1&pages=${response}`);
        try {
          await page.locator("#topicList").evaluate((list) => {
            list.scrollTop = list.scrollHeight;
          });
          if (response === "error")
            await page.locator('#topicList [role="alert"]').waitFor();
          else
            await expectSettled(() => rowsOf(page, "recent")).toEqual([
              "bot_atlas_c50",
            ]);
          await still(page);
          expect(await rowsOf(page, "pinned")).toHaveLength(50);
          // The app's shared QueryClient retries a failed read once.
          expect(
            (await reads(page)).filter((q) => q.cursor).map((q) => q.cursor),
          ).toEqual(response === "error" ? ["50", "50"] : ["50"]);
          await expectSettled(() =>
            page.getByRole("button", { name: "Load older subthreads" }).count(),
          ).toBe(0);
        } finally {
          await page.close();
        }
      }, 120_000);

    test(`Subthreads draws only the rows in sight and reads on as its end nears, in ${engine}`, async () => {
      const page = await open(engine, ATLAS);
      try {
        const filter = page.locator("#topicList [data-driver-filter]");
        await filter.hover();
        await filter.click();
        await page.getByRole("menuitemradio").nth(2).click();
        await expectSettled(() => reads(page)).toContainEqual({
          botId: "bot_atlas",
          archived: "false",
          limit: "50",
        });
        await still(page);
        // Fifty read (three of them pins), far fewer drawn.
        const drawn = await rowsOf(page, "recent");
        expect(drawn.length).toBeGreaterThan(0);
        expect(drawn.length).toBeLessThan(40);
        await page.evaluate(() => {
          const list = document.getElementById("topicList");
          if (list) list.scrollTop = list.scrollHeight;
        });
        await expectSettled(() => reads(page)).toContainEqual({
          botId: "bot_atlas",
          archived: "false",
          limit: "50",
          cursor: "50",
        });
      } finally {
        await page.close();
      }
    }, 120_000);

    /*
     * FOUND ON STAGING (build 293): a phone's All Bots drew For review and nothing under Subthreads,
     * while a computer listed five. The rows took their scroller from the list's ref, which React
     * sets only after the rows' own first layout: a list opened with its rows already read bound to
     * nothing, measured a window 0px tall and never drew. Rows read after it opened hid it, as they
     * do the first time a list opens. So each list is opened, left, and opened again from what was
     * read, with nothing read again.
     */
    test(`opened again with its rows already read, Subthreads draws them, phone and computer, in ${engine}`, async () => {
      const recentRows = (page: Page, list: string) =>
        page.locator(`${list} [data-bucket="recent"] [data-chat-key]`).count();
      // As staging served it: the list read from the server's subthread listing, For review above.
      const phone = await open(
        engine,
        "/?frame=phone&served=1&review=1",
        "light",
        390,
        "#open-phone-tab",
      );
      try {
        await phone.locator("#open-phone-tab").click();
        await expectSettled(() => recentRows(phone, "#phoneTopics")).not.toBe(
          0,
        );
        // The Bots in its place (the Subthreads list is gone), then Subthreads again.
        await phone.evaluate(() =>
          document.getElementById("open-phone-bots")?.click(),
        );
        await phone.locator("#phoneTopics").waitFor({ state: "detached" });
        const before = (await reads(phone)).length;
        await phone.evaluate(() =>
          document.getElementById("open-phone-tab")?.click(),
        );
        await phone.locator("#phoneTopics").waitFor();
        await expectSettled(() => recentRows(phone, "#phoneTopics")).not.toBe(
          0,
        );
        // Drawn from what was read: nothing was read again to draw it.
        expect((await reads(phone)).length).toBe(before);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await still(phone);
          await phone.screenshot({
            path: join(shots, `list-reopened-${engine}-390.png`),
          });
        }
      } finally {
        await phone.close();
      }

      const agent = (page: Page) =>
        page.evaluate(() => new URLSearchParams(location.search).get("agent"));
      const computer = await open(engine, `${ATLAS}&served=1&review=1`);
      try {
        await expectSettled(() => recentRows(computer, "#topicList")).not.toBe(
          0,
        );
        // Another Bot's list, then Atlas's again, within the app.
        await computer.evaluate(() =>
          window.appNavigate?.("/bot?agent=bot_juno"),
        );
        await expectSettled(() => agent(computer)).toBe("bot_juno");
        // Require Juno's own rows, so a frame still showing Atlas cannot satisfy the check.
        await expectSettled(() => rowsOf(computer, "review")).toEqual([
          "bot_juno_c0",
          "bot_juno_c2",
        ]);
        await expectSettled(() => rowsOf(computer, "recent")).toEqual([
          "bot_juno_c4",
        ]);
        const before = (await reads(computer)).length;
        await computer.evaluate(() =>
          window.appNavigate?.("/bot?agent=bot_atlas"),
        );
        await expectSettled(() => agent(computer)).toBe("bot_atlas");
        await expectSettled(() => rowsOf(computer, "recent")).toContain(
          "bot_atlas_c0",
        );
        expect((await reads(computer)).length).toBe(before);
        if (shots) {
          await still(computer);
          await computer.screenshot({
            path: join(shots, `list-reopened-${engine}-1440.png`),
          });
        }
      } finally {
        await computer.close();
      }
    }, 120_000);

    test(`a row counts the mentions not yet read, 99+ past 99, and reading it clears the count, in ${engine}`, async () => {
      const page = await open(engine, JUNO);
      try {
        const count = (id: string) =>
          page.locator(`#topicList [data-chat-key="${id}"] .mention-count`);
        await expectSettled(() =>
          count("bot_juno_c0").getAttribute("data-mentions"),
        ).toBe("3");
        // The exact count is spoken once. The visible 99+ pill must not run into the title.
        await page
          .getByRole("button", { name: /^Juno subthread 2, .*120 mentions/ })
          .waitFor();
        const labels = await page
          .locator("#topicList button[data-topic] .mention-count")
          .evaluateAll((badges) =>
            badges.map((badge) => {
              const row = badge.closest("button");
              return {
                titleOnly:
                  row?.textContent ===
                  row?.querySelector(".topic-title")?.textContent,
                badge: getComputedStyle(badge, "::before").content,
              };
            }),
          );
        expect(labels).toEqual([
          { titleOnly: true, badge: '"3"' },
          { titleOnly: true, badge: '"99+"' },
        ]);

        // Opened, it is read: the server is told, and its count goes; the other's stays.
        await page.locator('#topicList button[data-ref="bot_juno_c0"]').click();
        await page.waitForURL(`${ORIGIN}/channel/bot_juno_c0`);
        await expectSettled(() =>
          writes(page).then((all) => all.map((write) => write.path)),
        ).toContain(
          "/api/v2/organizations/org_acme/conversations/bot_juno_c0/mark-read",
        );
        await expectSettled(() => count("bot_juno_c0").count()).toBe(0);
        await expectSettled(() =>
          count("bot_juno_c2").getAttribute("data-mentions"),
        ).toBe("120");

        // Read, not only open: it stays clear once another is open.
        await page.locator('#topicList button[data-ref="bot_juno_c2"]').click();
        await page.waitForURL(`${ORIGIN}/channel/bot_juno_c2`);
        await still(page);
        await expectSettled(() => count("bot_juno_c0").count()).toBe(0);
        await expectSettled(() => count("bot_juno_c2").count()).toBe(0);
      } finally {
        await page.close();
      }
    }, 120_000);

    for (const theme of ["light", "dark"] as const)
      for (const width of [1440, 390] as const)
        test(`For review lists what waits, marked in its Bot's colour, and Dismiss from review takes a row out with Undo, in ${engine}, ${theme}, ${width}px`, async () => {
          const page = await open(engine, `${JUNO}&review=1`, theme, width);
          try {
            if (width < 768) await openRails(page);
            // The approval before the question, whatever the server's own rank.
            await expectSettled(() => rowsOf(page, "review")).toEqual([
              "bot_juno_c0",
              "bot_juno_c2",
            ]);
            await style(page);
            await still(page);
            // The solid marks draw at the design's 12px, in the row's Bot colour.
            const mark = await box(
              page,
              '#topicList [data-chat-key="bot_juno_c0"] .row-flag .icon-approval-mark',
            );
            expect({ width: mark.width, height: mark.height }).toEqual({
              width: 12,
              height: 12,
            });
            if (shots && engine === "chromium") {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(shots, `list-review-${theme}-${width}.png`),
              });
            }
            const row = page.locator(
              '#topicList [data-chat-key="bot_juno_c0"]',
            );
            await row.hover();
            const cross = row.locator("[data-row-dismiss]");
            await cross.waitFor();
            if (shots && engine === "chromium" && width >= 768) {
              // The row's tools fade in on hover: shot once they have.
              await still(page);
              await page.screenshot({
                path: join(shots, `list-review-hover-${theme}-${width}.png`),
              });
            }
            await cross.click();
            await expectSettled(() => writes(page)).toContainEqual({
              method: "POST",
              path: "/api/v2/organizations/org_acme/people/me/task-list/approval:juno_share/dismiss",
              body: undefined,
            });
            await expectSettled(() => rowsOf(page, "review")).toEqual([
              "bot_juno_c2",
            ]);
            const toast = page.locator(".undo-viewport .undo-toast");
            await toast.waitFor();
            await style(page);
            if (shots && engine === "chromium")
              await page.screenshot({
                path: join(
                  shots,
                  `list-review-dismissed-${theme}-${width}.png`,
                ),
              });
            await page.locator(".undo-viewport .undo-action").click();
            await expectSettled(() => rowsOf(page, "review")).toEqual([
              "bot_juno_c0",
              "bot_juno_c2",
            ]);
          } finally {
            await page.close();
          }
        }, 120_000);

    test(`archive offers Undo, which waits while pointed at, and Cmd/Ctrl+Z takes it, in ${engine}`, async () => {
      const page = await open(engine, ATLAS);
      try {
        const [first, second] = await rowsOf(page, "recent");
        const archive = async (id: string | undefined) => {
          const row = page.locator(`#topicList [data-chat-key="${id}"]`);
          await row.hover();
          await row.locator("[data-row-menu]").click();
          await page.locator('[data-action="archive"]').click();
        };
        await archive(first);
        await expectSettled(() => writes(page)).toContainEqual({
          method: "PATCH",
          path: `/api/v2/organizations/org_acme/conversations/${first}`,
          body: { archived: true },
        });
        await expectSettled(() => rowsOf(page, "recent")).not.toContain(first);
        await expectSettled(() => said(page)).toMatch(/Undo available\.$/);

        // Pointed at, it outlasts its time.
        const toast = page.locator(".undo-viewport .undo-toast");
        await toast.waitFor();
        await style(page);
        await toast.hover();
        // Longer than the offer's 6.5 s, on the page's clock, while the pointer rests on it.
        await page.clock.runFor(7_500);
        await expectSettled(() => toast.count()).toBe(1);
        await page.locator(".undo-viewport .undo-action").click();
        await expectSettled(() => writes(page)).toContainEqual({
          method: "PATCH",
          path: `/api/v2/organizations/org_acme/conversations/${first}`,
          body: { archived: false },
        });
        await expectSettled(() => rowsOf(page, "recent")).toContain(first);

        // Cmd/Ctrl+Z takes the newest offer.
        await archive(second);
        await expectSettled(() => toast.count()).toBe(1);
        await page.mouse.move(700, 450);
        await page.keyboard.press("ControlOrMeta+z");
        await expectSettled(() =>
          writes(page).then((all) =>
            all.filter(
              (write) =>
                write.path.endsWith(`/${second}`) &&
                (write.body as { archived?: boolean }).archived === false,
            ),
          ),
        ).toHaveLength(1);

        // Left alone, it goes.
        await archive(second);
        await expectSettled(() => toast.count()).toBe(1);
        await page.mouse.move(700, 450);
        await expectSettled(() => toast.count()).toBe(0);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`a pin moves by Alt+Arrow and by dragging, and Escape puts a drag back, in ${engine}`, async () => {
      const page = await open(engine, ATLAS);
      try {
        await expectSettled(() => rowsOf(page, "pinned")).toEqual(PINS);
        const [a, b, c] = PINS;

        // Alt+ArrowDown: a goes after b, focus stays on it, and its place is said.
        await pinnedButton(page, a).focus();
        await page.keyboard.press("Alt+ArrowDown");
        await expectSettled(() => writes(page)).toContainEqual({
          method: "PUT",
          path: `/api/v2/organizations/org_acme/conversations/${a}/pin-position`,
          body: { after: b },
        });
        await expectSettled(() => rowsOf(page, "pinned")).toEqual([b, a, c]);
        await expectSettled(() =>
          page.evaluate(
            () => (document.activeElement as HTMLElement | null)?.dataset.ref,
          ),
        ).toBe(a);
        await expectSettled(() => said(page)).toBe(
          "Atlas subthread 100, pinned position 2 of 3",
        );
        await still(page);

        // A drag that Escape ends moves nothing.
        const moves = async () =>
          (await writes(page)).filter((write) => write.method === "PUT").length;
        const before = await moves();
        const top = await box(
          page,
          `#topicList [data-bucket="pinned"] button[data-ref="${b}"]`,
        );
        const bottom = await box(
          page,
          `#topicList [data-bucket="pinned"] button[data-ref="${c}"]`,
        );
        await page.mouse.move(top.x + 60, top.y + 18);
        await page.mouse.down();
        await page.mouse.move(top.x + 60, top.y + 30, { steps: 3 });
        await page.mouse.move(top.x + 60, bottom.y + 30, { steps: 8 });
        await page.keyboard.press("Escape");
        await page.mouse.up();
        await expectSettled(() => rowsOf(page, "pinned")).toEqual([b, a, c]);
        await still(page);
        // at once: the drag is over and its rows at rest, and its cancel wrote nothing.
        expect(await moves()).toBe(before);

        // A drag that is let go moves b to the end.
        await page.mouse.move(top.x + 60, top.y + 18);
        await page.mouse.down();
        await page.mouse.move(top.x + 60, top.y + 30, { steps: 3 });
        await page.mouse.move(top.x + 60, bottom.y + 30, { steps: 8 });
        await page.mouse.up();
        await expectSettled(() => writes(page)).toContainEqual({
          method: "PUT",
          path: `/api/v2/organizations/org_acme/conversations/${b}/pin-position`,
          body: { after: c },
        });
        await expectSettled(() => rowsOf(page, "pinned")).toEqual([a, c, b]);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`the phone's Subthreads chooses its Bot, and a row's wrapper pins it and still drags, in ${engine}`, async () => {
      const page = await open(
        engine,
        "/?frame=phone",
        "light",
        390,
        "#open-subthreads",
      );
      try {
        await page.locator("#open-subthreads").click();
        const panel = page.locator("#side-panel");
        await panel
          .locator("#phoneTopics button[data-topic]")
          .first()
          .waitFor();
        await style(page);
        await still(page);
        const title = panel.locator("[data-choose-scope]");
        await expectSettled(() => title.getAttribute("aria-haspopup")).toBe(
          "dialog",
        );
        // All Bots: New Subthread is the head's, and there are no Bot tools.
        await expectSettled(() =>
          panel.locator(".side-panel-head [data-new-subthread]").count(),
        ).toBe(1);
        await expectSettled(() =>
          panel.locator("#phoneTopics [data-bot-chat]").count(),
        ).toBe(0);

        // Choose Atlas: its list is read, its tools sit above it, and the head's button goes.
        await title.click();
        const atlas = page.locator('[data-bot-choice="bot_atlas"]');
        await atlas.waitFor();
        // The Bots come in the person's own order, as the rail has them: Juno above Atlas.
        await expectSettled(() =>
          page.evaluate(() =>
            [
              ...document.querySelectorAll<HTMLElement>("[data-bot-choice]"),
            ].map((choice) => choice.dataset.botChoice),
          ),
        ).toEqual(["", "bot_juno", "bot_atlas"]);
        // The dialog's classes are compiled once it is drawn, as the toast's are above.
        await style(page);
        await still(page);
        await atlas.click();
        await expectSettled(() => reads(page)).toContainEqual({
          botId: "bot_atlas",
          archived: "false",
          driver: "person",
          limit: "50",
        });
        await panel.locator("#phoneTopics [data-bot-chat]").waitFor();
        await expectSettled(() =>
          panel.locator(".side-panel-head [data-new-subthread]").count(),
        ).toBe(0);
        await style(page);
        await still(page);
        for (const tool of [
          "[data-bot-chat]",
          "[data-bot-settings]",
          "#phoneTopics [data-new-subthread]",
          "#phoneTopics button[data-topic]",
        ])
          expect((await box(page, `#side-panel ${tool}`)).height).toBe(44);

        // Every row is in its wrapper, and the wrapper's Pin action unpins it.
        const pinned = (id: string | undefined) =>
          panel.locator(
            `#phoneTopics [data-bucket="pinned"] [data-swipe]:has([data-chat-key="${id}"])`,
          );
        const phoneRows = () =>
          page.evaluate(() =>
            [
              ...document.querySelectorAll<HTMLElement>(
                '#phoneTopics [data-bucket="pinned"] [data-chat-key]',
              ),
            ]
              .sort(
                (one, other) =>
                  one.getBoundingClientRect().top -
                  other.getBoundingClientRect().top,
              )
              .map((row) => row.dataset.chatKey),
          );
        await expectSettled(phoneRows).toEqual(PINS);
        const [a, b, c] = PINS;

        // A wrapped pin still drags into a new place: b goes to the end.
        // Found on Dec 31: the drag only took rows that were the section's own children.
        const top = await box(
          page,
          `#phoneTopics [data-bucket="pinned"] button[data-ref="${b}"]`,
        );
        const bottom = await box(
          page,
          `#phoneTopics [data-bucket="pinned"] button[data-ref="${c}"]`,
        );
        await page.mouse.move(top.x + 60, top.y + 22);
        await page.mouse.down();
        await page.mouse.move(top.x + 60, top.y + 34, { steps: 3 });
        await page.mouse.move(top.x + 60, bottom.y + 34, { steps: 8 });
        await page.mouse.up();
        await expectSettled(() => writes(page)).toContainEqual({
          method: "PUT",
          path: `/api/v2/organizations/org_acme/conversations/${b}/pin-position`,
          body: { after: c },
        });
        await expectSettled(phoneRows).toEqual([a, c, b]);
        await still(page);

        if (shots && engine === "chromium") {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, "list-phone-subthreads-light-390.png"),
          });
        }

        await pinned(a).locator("[data-swipe-pin]").click();
        await expectSettled(() => writes(page)).toContainEqual({
          method: "PATCH",
          path: `/api/v2/organizations/org_acme/conversations/${a}`,
          body: { pinned: false },
        });
        await expectSettled(phoneRows).toEqual([c, b]);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`holding a phone's row shows its options under a preview, and only those, in ${engine}`, async () => {
      const page = await open(
        engine,
        "/?frame=phone",
        "light",
        390,
        "#open-phone-rows",
      );
      try {
        await page.locator("#open-phone-rows").click();
        const panel = page.locator("#side-panel");
        await panel
          .locator("#phoneTopics button[data-topic]")
          .first()
          .waitFor();
        await style(page);
        await still(page);
        await panel.locator("[data-choose-scope]").click();
        const atlas = page.locator('[data-bot-choice="bot_atlas"]');
        await atlas.waitFor();
        await style(page);
        await still(page);
        await atlas.click();
        const [a, b] = PINS;
        const row = (id: string | undefined) =>
          panel.locator(`#phoneTopics button[data-topic][data-ref="${id}"]`);
        await row(a).waitFor();
        await style(page);
        await still(page);

        // The menu key on the first pin: its options, under the subthread and the Bot that owns it.
        await row(a).focus();
        await page.keyboard.press("Shift+F10");
        const sheet = page.locator(".phone-row-preview");
        await sheet.waitFor();
        await style(page);
        await still(page);
        await expectSettled(() =>
          sheet.locator("[data-phone-preview-open]").getAttribute("aria-label"),
        ).toBe("Open subthread, Atlas subthread 100");
        await expectSettled(() =>
          sheet.locator("[data-phone-preview-owner] bdi").textContent(),
        ).toBe("Atlas");
        // The row's options, the menu's own list, less Open subthread: the preview is that.
        expect(
          await sheet
            .locator("[data-action]")
            .evaluateAll((items) =>
              items.map((item) => item.getAttribute("data-action")),
            ),
        ).toEqual(["pin", "rename", "down", "options", "archive", "remove"]);
        // Only the preview: the row's other menu stays shut.
        await expectSettled(() => page.locator(".row-menu").count()).toBe(0);
        if (shots && engine === "chromium") {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, "list-phone-row-preview-light-390.png"),
          });
        }

        // An option does what the menu's does, and the sheet closes.
        await sheet.locator('[data-action="pin"]').click();
        await expectSettled(() => writes(page)).toContainEqual({
          method: "PATCH",
          path: `/api/v2/organizations/org_acme/conversations/${a}`,
          body: { pinned: false },
        });
        await sheet.waitFor({ state: "detached" });

        // Showing a preview reads nothing; its subthread opens only from it.
        await row(b).focus();
        await page.keyboard.press("Shift+F10");
        await sheet.waitFor();
        expect(
          (await writes(page)).filter((write) => write.path.includes(b ?? "")),
        ).toEqual([]);
        await sheet.locator("[data-phone-preview-open]").click();
        await page.waitForURL(`${ORIGIN}/channel/${b}`);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`a row's Delete asks, deletes the subthread once and takes its row out, desktop and phone, light and dark, in ${engine}`, async () => {
      /*
       * The design's row menu ends Archive, Delete (P:8534); Delete asks "Delete subthread?", and once
       * it's gone the list says "Subthread deleted." (its `remove`). A phone holds the row for the
       * same options.
       */
      const shoot = async (page: Page, name: string) => {
        if (!shots || engine !== "chromium") return;
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: join(shots, name) });
      };
      for (const theme of ["light", "dark"] as const)
        for (const width of [1440, 390] as const) {
          const phone = width < 768;
          const page = phone
            ? await open(
                engine,
                "/?frame=phone",
                theme,
                width,
                "#open-phone-rows",
              )
            : await open(engine, ATLAS, theme, width);
          try {
            const root = phone ? "#phoneTopics" : "#topicList";
            let id: string | undefined;
            if (phone) {
              await page.locator("#open-phone-rows").click();
              const panel = page.locator("#side-panel");
              await panel
                .locator("#phoneTopics button[data-topic]")
                .first()
                .waitFor();
              await style(page);
              await still(page);
              await panel.locator("[data-choose-scope]").click();
              const atlas = page.locator('[data-bot-choice="bot_atlas"]');
              await atlas.waitFor();
              await style(page);
              await still(page);
              await atlas.click();
              id = PINS[0];
              const row = panel.locator(
                `#phoneTopics button[data-topic][data-ref="${id}"]`,
              );
              await row.waitFor();
              await row.focus();
              await page.keyboard.press("Shift+F10");
              const sheet = page.locator(".phone-row-preview");
              await sheet.waitFor();
              await style(page);
              await still(page);
              await shoot(page, `rowdelete-options-${theme}-${width}.png`);
              await sheet.locator('[data-action="remove"]').click();
            } else {
              [id] = await rowsOf(page, "recent");
              const row = page.locator(`#topicList [data-chat-key="${id}"]`);
              await row.hover();
              await row.locator("[data-row-menu]").click();
              const menu = page.locator(".row-menu");
              await menu.waitFor();
              await style(page);
              await still(page);
              // Delete is last, after Archive, as the design's menu has it.
              await expectSettled(() =>
                menu
                  .locator("[data-action]")
                  .evaluateAll((items) =>
                    items.map((item) => item.getAttribute("data-action")),
                  )
                  .then((actions) => actions.slice(-2)),
              ).toEqual(["archive", "remove"]);
              await shoot(page, `rowdelete-options-${theme}-${width}.png`);
              await menu.locator('[data-action="remove"]').click();
            }
            const ask = page.getByRole("dialog", { name: "Delete subthread?" });
            await ask.waitFor();
            await style(page);
            await still(page);
            await shoot(page, `rowdelete-ask-${theme}-${width}.png`);
            await ask
              .getByRole("button", { name: "Delete", exact: true })
              .click();

            const path = `/api/v2/organizations/org_acme/conversations/${id}`;
            const deletes = () =>
              writes(page).then((all) =>
                all.filter((write) => write.method === "DELETE"),
              );
            await expectSettled(deletes).toHaveLength(1);
            const [gone] = await deletes();
            expect(gone?.path).toBe(path);
            expect((gone as { key?: string } | undefined)?.key).toBeTruthy();
            await expectSettled(() =>
              page.locator(`${root} [data-chat-key="${id}"]`).count(),
            ).toBe(0);
            await expectSettled(() => said(page)).toBe("Subthread deleted.");
            await ask.waitFor({ state: "detached" });
            await still(page);
            await shoot(page, `rowdelete-after-${theme}-${width}.png`);
          } finally {
            await page.close();
          }
        }
    }, 240_000);
  }
});
