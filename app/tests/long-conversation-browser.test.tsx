import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { stylesheet as appStylesheet, style } from "./page-style";
import { test } from "./renderer-crash";
import { watchResizeLoops } from "./resize-loops";

/**
 * A long conversation in a real browser: it opens at its newest messages, the older ones are read a
 * page at a time as the reader scrolls to the top, and the reader stays on the message they were
 * reading while each page goes in above it. In both themes, at a phone's width and a desktop's, for
 * 1,000 messages and for 10,000.
 *
 * Drawn from the real transcript and the app's stylesheet; the store is played by the fixture, which
 * holds the newest 100 and hands over each older page of 100 after a short wait
 * (long-conversation-browser.fixture.tsx).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/long-conversation-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved there.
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
const WIDTHS = [390, 1440] as const;
const THEMES = ["light", "dark"] as const;
const TOTALS = [1_000, 10_000] as const;
const VIEWPORT = "[data-slot=message-scroller-viewport]";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "long-conversation-browser.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

/** A group of this many lines, as `listConversationMessages` answers it: newest first, paged. */
const GROUP_LINES = 1_000;
/** Each read of the group's lines, as asked. */
const groupReads: string[] = [];

function groupAnswer(path: string, url: URL): unknown {
  const at = "/api/v2/organizations/default/conversations/group-long";
  if (path === `${at}/members`)
    return {
      members: [
        { kind: "bot", id: "errands", name: "Errand Helper" },
        {
          kind: "person",
          id: "me",
          name: "Me",
          email: "me@example.test",
          creator: true,
        },
      ],
      nextCursor: null,
    };
  if (path !== `${at}/messages`) return undefined;
  groupReads.push(url.search);
  const limit = Number(url.searchParams.get("limit") ?? "50");
  const from = Number(url.searchParams.get("cursor") ?? "0");
  const newestFirst = Array.from({ length: GROUP_LINES }, (_, offset) => {
    const index = GROUP_LINES - 1 - offset;
    const bot = index % 2 === 1;
    return {
      id: `line-${index}`,
      role: bot ? "bot" : "person",
      personId: "me",
      botId: bot ? "errands" : null,
      text:
        index === 851
          ? "Here is the [errands list](https://example.test/errands)."
          : bot
            ? `Line ${index}. The errands are booked for Thursday.`
            : `Line ${index}: what is left for this week?`,
      status: "completed",
      createdAt: new Date(Date.UTC(2026, 10, 1) + index * 60_000).toISOString(),
    };
  });
  const page = newestFirst.slice(from, from + limit);
  return {
    messages: page,
    nextCursor: from + limit < newestFirst.length ? String(from + limit) : null,
  };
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

async function open(
  engine: string,
  theme: (typeof THEMES)[number],
  width: number,
  query: string,
  {
    beforeLoad,
    busy = false,
    holdOlder,
    styledFromStart,
  }: {
    beforeLoad?: (page: Page) => Promise<void>;
    busy?: boolean;
    /** Keep the older page in flight while measuring where the wheel actually stopped. */
    holdOlder?: Promise<void>;
    /** The app's whole stylesheet in the page from its first frame. */
    styledFromStart?: boolean;
  } = {},
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  if (busy) await page.addInitScript(busyPage);
  if (holdOlder && !query.includes("screen=group"))
    await page.exposeFunction("waitForOlder", () => holdOlder);
  /*
   * A group reads older lines when its lines don't fill its view, so it is styled before it is drawn,
   * as the app is. Drawn unstyled, its view filled nothing and it read page after page. The rest is
   * styled once drawn, as before.
   */
  const early =
    styledFromStart || query.includes("screen=group")
      ? await appStylesheet()
      : "";
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    const asked = new URL(route.request().url());
    const groupRead = groupAnswer(path, asked);
    if (groupRead) {
      // An older page takes a moment, as a read does, so the view has stopped moving before it lands.
      if (asked.searchParams.has("cursor"))
        await (holdOlder ??
          new Promise((resolve) => setTimeout(resolve, 2_500)));
      return route.fulfill({ json: groupRead });
    }
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>${early}</style></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
    });
  });
  await beforeLoad?.(page);
  await page.goto(`${ORIGIN}/?${query}`);
  await page
    .locator(
      query.includes("screen=group")
        ? "[data-transcript-column] p"
        : "[data-message-id]",
    )
    .first()
    .waitFor({ timeout: 15_000 });
  await style(page);
  return page;
}

/**
 * A busy page, as a phone's or a loaded machine's is: a zero-delay timer runs only once a frame has
 * been drawn after it was set. On an idle page such a timer nearly always comes first; on a busy one
 * the frame can, and code that hangs a hold on one and lets it go on the other is only right in one
 * order. Run in the page, before its own scripts. A timer cleared before it runs still never runs.
 */
function busyPage() {
  const set = window.setTimeout.bind(window);
  const clear = window.clearTimeout.bind(window);
  /** The zero-delay timers set and not yet run or cleared. */
  const waiting = new Set<number>();
  const later = ((run: TimerHandler, ms?: number, ...rest: unknown[]) => {
    if (ms) return set(run, ms, ...rest);
    // Held for a moment it never reaches, only so the page has an id it can clear.
    const id = set(() => {}, 2 ** 31 - 1);
    waiting.add(id);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (!waiting.delete(id)) return;
        clear(id);
        if (typeof run === "function") run(...rest);
      }),
    );
    return id;
  }) as typeof window.setTimeout;
  window.setTimeout = later;
  window.clearTimeout = ((id?: number) => {
    if (id !== undefined) waiting.delete(id);
    clear(id);
  }) as typeof window.clearTimeout;
}

/**
 * The first line of words in a transcript's view, and how far below the top of the view it sits:
 * found by what it says, so it reads the same whatever draws the rows.
 */
function firstLineInView(page: Page) {
  return page.evaluate(() => {
    const column = document.querySelector("[data-transcript-column]");
    const view = column?.parentElement;
    if (!column || !view) throw new Error("no transcript");
    const top = view.getBoundingClientRect().top;
    for (const line of column.querySelectorAll("*")) {
      const text = line.textContent?.trim() ?? "";
      // A line of a message's words: not the line that says older ones are on their way.
      if (
        line.childElementCount > 0 ||
        text.length < 12 ||
        line.closest("[data-older-messages]")
      )
        continue;
      const box = line.getBoundingClientRect();
      if (box.bottom > top + 1) return { text, top: box.top - top };
    }
    throw new Error("no line in view");
  });
}

/** Where the line that says `text` sits below the top of its transcript's view now. */
function lineTop(page: Page, text: string) {
  return page.evaluate((wanted) => {
    const column = document.querySelector("[data-transcript-column]");
    const view = column?.parentElement;
    if (!column || !view) throw new Error("no transcript");
    const line = [...column.querySelectorAll("*")].find(
      (element) =>
        element.childElementCount === 0 &&
        element.textContent?.trim() === wanted,
    );
    if (!line) throw new Error(`no line ${wanted}`);
    return line.getBoundingClientRect().top - view.getBoundingClientRect().top;
  }, text);
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** The first message row in view, and how far below the top of the view it sits. */
function firstInView(page: Page) {
  return page.evaluate((selector) => {
    const view = document.querySelector(selector) as HTMLElement;
    const top = view.getBoundingClientRect().top;
    for (const row of view.querySelectorAll<HTMLElement>("[data-message-id]")) {
      const box = row.getBoundingClientRect();
      if (box.bottom > top + 1)
        return { id: row.dataset.messageId as string, offset: box.top - top };
    }
    throw new Error("no row in view");
  }, VIEWPORT);
}

/**
 * Once the view has stopped moving: a wheel's scroll can still be going after its last event (WebKit
 * on Linux carries it on), and a place measured meanwhile is not where the reader ends up.
 */
async function settled(page: Page, selector: string) {
  let last = Number.NaN;
  for (let unmoved = 0, tries = 0; unmoved < 3 && tries < 50; tries += 1) {
    await frames(page, 6);
    const now = await page.evaluate(
      (s) => (document.querySelector(s) as HTMLElement).scrollTop,
      selector,
    );
    unmoved = now === last ? unmoved + 1 : 0;
    last = now;
  }
}

/** `count` of the page's own frames: the page's clock, not the test's. */
function frames(page: Page, count: number) {
  return page.evaluate(
    (left) =>
      new Promise<void>((done) => {
        const next = (n: number) =>
          n <= 0 ? done() : requestAnimationFrame(() => next(n - 1));
        next(left);
      }),
    count,
  );
}

/** Where a row sits below the top of the view now. */
function offsetOf(page: Page, id: string) {
  return page.evaluate(
    ([selector, wanted]) => {
      const view = document.querySelector(selector as string) as HTMLElement;
      const row = view.querySelector(`[data-message-id="${wanted}"]`);
      if (!row) throw new Error(`row ${wanted} is gone`);
      return row.getBoundingClientRect().top - view.getBoundingClientRect().top;
    },
    [VIEWPORT, id],
  );
}

/**
 * Scroll back to the very top of what is drawn as a person does, with the wheel, until every held
 * row is drawn. A wheel, not `scrollTop`: the transcript stops following the end on the person's
 * own input, as it does in the app.
 */
async function toTheTop(page: Page, { exact = false } = {}) {
  const view = page.locator(VIEWPORT);
  const box = await steadyBox(view);
  if (!box) throw new Error("no transcript");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let tries = 0; tries < 120; tries += 1) {
    await page.mouse.wheel(0, -2_000);
    await frames(page, 4);
    // clock: a look for something that may not come, so it stops looking after this long.
    const state = await page
      .locator("[data-older-messages]")
      .getAttribute("data-older-messages", { timeout: 100 })
      .catch(() => null);
    if (state !== "reading" && state !== "failed") continue;
    // A read starts up to 800px before the edge. A test that holds the response can
    // keep wheeling all the way there, even where WebKit splits one wheel over frames.
    if (!exact || (await view.evaluate((element) => element.scrollTop <= 0)))
      return;
  }
  throw new Error("never reached the top of what is held");
}

describe.skipIf(!asked)("a long conversation", () => {
  for (const engine of engines)
    test(`mounting older messages never retries a failed reactions read, and reconnecting restores the reaction in ${engine}`, async () => {
      const older = Promise.withResolvers<void>();
      const path = "/api/v2/organizations/default/reactions";
      let available = false;
      const reads: string[] = [];
      const page = await open(
        engine,
        "light",
        390,
        "total=500&redesign&reactions",
        {
          holdOlder: older.promise,
          styledFromStart: true,
          beforeLoad: async (page) => {
            await page.route(
              (url) => url.pathname === path,
              async (route) => {
                const url = new URL(route.request().url());
                reads.push(url.searchParams.get("threadId") ?? "");
                if (!available)
                  return route.fulfill({
                    status: 404,
                    json: { detail: "Not found." },
                  });
                return route.fulfill({
                  json: {
                    reactions: [
                      {
                        messageId: "m400",
                        agentId: "ledger",
                        emoji: "👍",
                        createdAt: "2026-11-12T22:01:00.000Z",
                      },
                    ],
                    nextCursor: null,
                  },
                });
              },
            );
          },
        },
      );
      try {
        // Let the query client's own bounded retries finish before any more rows mount.
        await still(page);
        const opening = reads.length;
        expect(opening).toBeGreaterThan(0);
        await toTheTop(page, { exact: true });
        await page.locator('[data-message-id="m400"]').waitFor();
        older.resolve();
        await page
          .locator('[data-message-id="m380"]')
          .waitFor({ state: "attached" });
        await still(page);
        await shoot(page, `reactions-before-reconnect-${engine}`);
        expect(reads).toHaveLength(opening);
        await expectSettled(() =>
          page.locator("[data-slot=reactions]").count(),
        ).toBe(0);

        await page.context().setOffline(true);
        await expectSettled(() => page.evaluate(() => navigator.onLine)).toBe(
          false,
        );
        available = true;
        await page.context().setOffline(false);
        const reaction = page.locator(
          '[data-message-id="m400"] [data-slot=reactions]',
        );
        await reaction.waitFor();
        await still(page);
        await expectSettled(() => reaction.getByRole("img").count()).toBe(1);
        await expectSettled(() =>
          page.locator("[data-slot=reactions]").count(),
        ).toBe(1);
        expect(reads).toEqual(Array(opening + 1).fill("thread-long"));
        await shoot(page, `reactions-reconnected-${engine}`);
      } finally {
        older.resolve();
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    test(`a busy group reads an older page once across consecutive scrolls in ${engine}`, async () => {
      groupReads.length = 0;
      const older = Promise.withResolvers<void>();
      const page = await open(engine, "dark", 1440, "screen=group&redesign", {
        busy: true,
        holdOlder: older.promise,
      });
      try {
        const view = page.locator(VIEWPORT);
        // A scrollbar drag crosses the prefetch margin and reaches the top on
        // consecutive frames, before the query cache's notification is drawn.
        await view.evaluate((element) => {
          element.scrollTop = 550;
          requestAnimationFrame(() => {
            element.scrollTop = 0;
          });
        });
        await page.locator('[data-older-messages="reading"]').waitFor();
        await settled(page, VIEWPORT);
        older.resolve();
        await page.locator('[data-message-id="line-899"]').waitFor();
        await still(page);
        expect(
          groupReads.filter((read) => read.includes("cursor")),
        ).toHaveLength(1);
      } finally {
        older.resolve();
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    for (const width of WIDTHS)
      test(`repeated prepends in the redesign keep the first visible message in place in ${engine}, ${width}px`, async () => {
        const older = Promise.withResolvers<void>();
        let resizeLoops: (() => Promise<string[]>) | undefined;
        const page = await open(engine, "light", width, "total=500&redesign", {
          beforeLoad: async (page) => {
            resizeLoops = await watchResizeLoops(page);
          },
          styledFromStart: true,
          holdOlder: older.promise,
        });
        try {
          await page.locator('[data-message-id="m499"]').waitFor();
          await toTheTop(page, { exact: true });
          await settled(page, VIEWPORT);
          const before = await firstInView(page);
          expect(before.id).toBe("m400");
          await expectSettled(() =>
            page.evaluate(() => window.olderReads),
          ).toBe(1);
          older.resolve();
          await page
            .locator('[data-message-id="m380"]')
            .waitFor({ state: "attached" });
          await still(page);
          expect(
            Math.abs((await offsetOf(page, before.id)) - before.offset),
          ).toBeLessThanOrEqual(4);
          // Move the scrollbar to the exact start. This page is already in memory, so any
          // remaining momentum from a wheel would carry on through it after the prepend.
          await page.locator(VIEWPORT).evaluate((view) => {
            view.scrollTop = 0;
          });
          await page
            .locator('[data-message-id="m360"]')
            .waitFor({ state: "attached" });
          await still(page);
          expect(
            Math.abs((await offsetOf(page, "m380")) - before.offset),
          ).toBeLessThanOrEqual(4);
          const rows = page.locator("[data-slot=message-scroller-item]");
          await expectSettled(async () => (await rows.count()) < 100).toBe(
            true,
          );
          await shoot(page, `windowed-prepend-${engine}-${width}`);
          // A spacer resized twice in one frame can drop WebKit's next size notification.
          expect(await resizeLoops?.()).toEqual([]);
        } finally {
          older.resolve();
          await page.close();
        }
      }, 60_000);

  for (const engine of engines)
    for (const width of WIDTHS)
      test(`a long redesigned group holds the first unread line and a bounded window as older pages arrive in ${engine}, ${width}px`, async () => {
        groupReads.length = 0;
        const older = Promise.withResolvers<void>();
        const page = await open(
          engine,
          "dark",
          width,
          "screen=group&redesign&readThrough=950",
          { holdOlder: older.promise },
        );
        const viewport = "div:has(> [data-transcript-column])";
        const top = (id: string) =>
          page.locator(`[data-message-id="${id}"]`).evaluate((line) => {
            const view = line.closest("[data-slot=message-scroller-viewport]");
            if (!view) throw new Error("Missing group viewport");
            return (
              line.getBoundingClientRect().top -
              view.getBoundingClientRect().top
            );
          });
        try {
          await page.locator('[data-message-id="line-951"]').waitFor();
          await settled(page, viewport);
          const first = await top("line-951");
          expect(first).toBeGreaterThanOrEqual(0);
          expect(first).toBeLessThanOrEqual(80);
          const rows = page.locator("[data-slot=message-scroller-item]");
          await expectSettled(async () => (await rows.count()) < 100).toBe(
            true,
          );
          await toTheTop(page, { exact: true });
          await page.locator('[data-older-messages="reading"]').waitFor();
          await settled(page, viewport);
          const before = await top("line-900");
          expect(before).toBeGreaterThanOrEqual(0);
          expect(before).toBeLessThanOrEqual(80);
          older.resolve();
          await page.locator('[data-message-id="line-899"]').waitFor();
          await still(page);
          expect(
            Math.abs((await top("line-900")) - before),
          ).toBeLessThanOrEqual(4);
          await expectSettled(async () => (await rows.count()) < 100).toBe(
            true,
          );
          expect(
            groupReads.filter((read) => read.includes("cursor")),
          ).toHaveLength(1);
          await shoot(page, `group-windowed-${engine}-${width}`);
          // Files and links can know a link's address without knowing its line.
          await expectSettled(() =>
            page.locator('[data-message-id="line-851"]').count(),
          ).toBe(0);
          await page.evaluate(() => window.showGroupLink());
          const link = page.locator(
            'a[href="https://example.test/errands"][data-shown-in-chat]',
          );
          await expectSettled(() =>
            link.evaluate(
              (node) =>
                node === document.activeElement &&
                node
                  .closest("[data-message-id]")
                  ?.getAttribute("data-message-id"),
            ),
          ).toBe("line-851");
          await settled(page, viewport);
          await expectSettled(
            async () => Math.abs((await top("line-851")) - 450) < 100,
          ).toBe(true);
          await expectSettled(async () => (await rows.count()) < 100).toBe(
            true,
          );
          await shoot(page, `group-link-${engine}-${width}`);
        } finally {
          older.resolve();
          await page.close();
        }
      }, 60_000);

  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of WIDTHS)
        for (const total of TOTALS)
          test(`opens at its newest message and reads older pages with the reader held in place, in ${engine}, ${theme}, at ${width}px, with ${total.toLocaleString("en")} messages`, async () => {
            // The page takes long enough to come that the view has stopped moving before it does.
            const page = await open(
              engine,
              theme,
              width,
              `total=${total}&delay=2500`,
            );
            const name = `long-${total}-${engine}-${theme}-${width}`;
            try {
              // The newest message is in view; the first is nowhere on the page.
              await page
                .getByText(`Answer ${total - 1}.`, { exact: false })
                .waitFor();
              await expectSettled(() =>
                page.getByText("Question 0:").count(),
              ).toBe(0);
              await shoot(page, `${name}-open`);

              // Scrolled to the top of what is held, the older page is asked for, and said so.
              await toTheTop(page);
              await settled(page, VIEWPORT);
              const before = await firstInView(page);
              await page.locator('[data-older-messages="reading"]').waitFor();
              await shoot(page, `${name}-loading`);
              expect(await page.evaluate(() => window.olderReads)).toBe(1);

              // It goes in above: the reader is still on the same message, where it was.
              await page
                .locator(`[data-message-id="m${total - 101}"]`)
                .waitFor({ state: "attached" });
              await still(page);
              const after = await offsetOf(page, before.id);
              expect(Math.abs(after - before.offset)).toBeLessThanOrEqual(4);
              await shoot(page, `${name}-older`);

              // Nothing wider than the page.
              expect(
                await page.evaluate(
                  () =>
                    document.documentElement.scrollWidth >
                    document.documentElement.clientWidth,
                ),
              ).toBe(false);
            } finally {
              await page.close();
            }
          }, 60_000);

  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of WIDTHS)
        test(`a group opens at its newest line and reads older lines with the reader held in place, in ${engine}, ${theme}, at ${width}px`, async () => {
          groupReads.length = 0;
          const page = await open(engine, theme, width, "screen=group");
          const name = `group-${engine}-${theme}-${width}`;
          /** Where a line sits below the top of the group's scrolling view. */
          const lineTop = (text: string) =>
            page.evaluate((wanted) => {
              const column = document.querySelector("[data-transcript-column]");
              const view = column?.parentElement as HTMLElement;
              const line = [...(column?.querySelectorAll("*") ?? [])].find(
                (element) =>
                  element.childElementCount === 0 &&
                  element.textContent?.startsWith(wanted),
              );
              if (!line) throw new Error(`no line ${wanted}`);
              return (
                line.getBoundingClientRect().top -
                view.getBoundingClientRect().top
              );
            }, text);
          try {
            await page
              .getByText(`Line ${GROUP_LINES - 1}.`, { exact: false })
              .waitFor();
            await shoot(page, `${name}-open`);
            // Opened with its newest page alone: one read, and no older line drawn.
            expect(
              groupReads.filter((read) => read.includes("cursor")),
            ).toEqual([]);
            await expectSettled(() =>
              page
                .getByText(`Line ${GROUP_LINES - 101}.`, { exact: false })
                .count(),
            ).toBe(0);

            // Back to the top with the wheel: the page before is read, and goes in above.
            const view = page.locator("[data-transcript-column]").locator("..");
            const box = await steadyBox(view);
            if (!box) throw new Error("no view");
            await page.mouse.move(
              box.x + box.width / 2,
              box.y + box.height / 2,
            );
            for (let tries = 0; tries < 40; tries += 1) {
              await page.mouse.wheel(0, -3_000);
              await frames(page, 3);
              if (
                (await page
                  .locator('[data-older-messages="reading"]')
                  .count()) > 0
              )
                break;
            }
            await page.locator('[data-older-messages="reading"]').waitFor();
            await settled(page, "div:has(> [data-transcript-column])");
            const held = `Line ${GROUP_LINES - 100}:`;
            const before = await lineTop(held);
            await shoot(page, `${name}-loading`);
            await page
              .getByText(`Line ${GROUP_LINES - 101}.`, { exact: false })
              .waitFor({ state: "attached" });
            await still(page);
            expect(
              Math.abs((await lineTop(held)) - before),
            ).toBeLessThanOrEqual(4);
            await shoot(page, `${name}-older`);
          } finally {
            await page.close();
          }
        }, 60_000);

  /*
   * A group with lines a Bot said since the person last read it opens on the first of them, as Slack
   * and Teams open on the first unread message, when landing at the newest line would put it above
   * the top of the view (`opening-place.ts`). Opened as its route opens it, marking it read, so the
   * place comes from what was unread before the mark. The group opened with nothing unread lands at
   * its newest line (the test above).
   */
  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of WIDTHS)
        test(`a group with unread lines opens on the first of them, in ${engine}, ${theme}, at ${width}px`, async () => {
          const query = "screen=group&readThrough=970";
          /*
           * Styled from its first frame, as the app is: where it opens is measured against the layout
           * the person sees, not one the stylesheet changes after the landing.
           */
          const page = await open(engine, theme, width, query, {
            styledFromStart: true,
          });
          try {
            await page
              .getByText(`Line ${GROUP_LINES - 1}.`, { exact: false })
              .waitFor();
            await still(page);
            const view = "div:has(> [data-transcript-column])";
            await settled(page, view);
            await shoot(page, `group-unread-${engine}-${theme}-${width}`);
            const place = await page.evaluate((selector) => {
              const scroller = document.querySelector(selector) as HTMLElement;
              const first = scroller.querySelector(
                '[data-message-id="line-971"]',
              );
              if (!first) throw new Error("no first unread line");
              return {
                top:
                  first.getBoundingClientRect().top -
                  scroller.getBoundingClientRect().top,
                fromEnd:
                  scroller.scrollHeight -
                  scroller.scrollTop -
                  scroller.clientHeight,
              };
            }, view);
            // The first unread line at the top of the view, the newest ones below it.
            expect(place.top).toBeGreaterThanOrEqual(0);
            expect(place.top).toBeLessThanOrEqual(80);
            expect(place.fromEnd).toBeGreaterThan(0);
          } finally {
            await page.close();
          }
        }, 60_000);

  /*
   * A CONVERSATION WHOSE STORE IS SLOW holds the reader in place page after page too. Found in the
   * real product on a 3,300-message conversation: the opening's read gave up at its deadline, the
   * placeholder came down with nothing drawn, and the newest page arrived from the read after it.
   * Every row then went in below the block the scroller counts as its first child, so an older page
   * was never seen as rows put in above: in Safari the reader was moved to the top of each page
   * (thrown back 45 turns at a time) and the next page was read at once with nobody scrolling, and
   * the next, through the whole history; Chrome held only where its own scroll anchoring did.
   * Two pages deep, each read once, the reader on the same line after each.
   */
  for (const engine of engines)
    test(`a conversation whose newest page comes after its placeholder holds the reader in place page after page, and reads each page once, in ${engine}`, async () => {
      const total = 1_000;
      const page = await open(
        engine,
        "light",
        1440,
        `total=${total}&delay=1500&opening=late`,
      );
      try {
        await page
          .getByText(`Answer ${total - 1}.`, { exact: false })
          .waitFor();
        for (const read of [1, 2]) {
          await toTheTop(page);
          await settled(page, VIEWPORT);
          const before = await firstInView(page);
          await page.locator('[data-older-messages="reading"]').waitFor();
          await page
            .locator(`[data-message-id="m${total - 100 * read - 1}"]`)
            .waitFor({ state: "attached" });
          await still(page);
          const after = await offsetOf(page, before.id);
          expect(Math.abs(after - before.offset)).toBeLessThanOrEqual(4);
          // Nobody scrolled: no other page is read.
          await settled(page, VIEWPORT);
          expect(await page.evaluate(() => window.olderReads)).toBe(read);
          await shoot(page, `long-late-opening-${engine}-page-${read}`);
        }
      } finally {
        await page.close();
      }
    }, 90_000);

  /*
   * A CONVERSATION AT ITS NEWEST MESSAGE STAYS AT THE VERY END WHEN THE COLUMN UNDER IT CHANGES. Found
   * in Safari on a 3,300-message conversation: it opened 26 px short of the end, the newest line cut
   * off under the box. A notice above the box went as the conversation opened, which gave the view
   * its height back; the browser had already kept the end in view by moving the view up, and the
   * view was then moved up again by the same height to keep its bottom edge (`keepTheBottomEdge`).
   */
  for (const engine of engines)
    test(`a conversation at its newest message stays at the very end as a notice under it comes and goes, in ${engine}`, async () => {
      const page = await open(engine, "light", 1440, "total=1000&notice=1");
      /** How far the view is from the very end of the conversation. */
      const fromEnd = () =>
        page.evaluate((selector) => {
          const view = document.querySelector(selector) as HTMLElement;
          return view.scrollHeight - view.scrollTop - view.clientHeight;
        }, VIEWPORT);
      try {
        await page.getByText("Answer 999.", { exact: false }).waitFor();
        await still(page);
        await settled(page, VIEWPORT);
        expect(await fromEnd()).toBeLessThanOrEqual(1);
        for (const shown of [false, true, false]) {
          await page.evaluate((now) => window.showNotice(now), shown);
          await still(page);
          await settled(page, VIEWPORT);
          expect(await fromEnd()).toBeLessThanOrEqual(1);
        }
        await shoot(page, `long-notice-${engine}`);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const engine of engines)
    for (const theme of THEMES)
      test(`a page that couldn't be read says so with Try again, and Try again reads it, in ${engine}, ${theme}`, async () => {
        const page = await open(
          engine,
          theme,
          390,
          "total=1000&fail=1&delay=200",
        );
        try {
          await toTheTop(page);
          await page.locator('[data-older-messages="failed"]').waitFor();
          await page.getByText("Couldn’t load earlier messages.").waitFor();
          await shoot(page, `long-failed-${engine}-${theme}-390`);
          await page.getByRole("button", { name: "Try again" }).click();
          await page
            .locator('[data-message-id="m899"]')
            .waitFor({ state: "attached" });
          expect(await page.evaluate(() => window.olderReads)).toBe(2);
        } finally {
          await page.close();
        }
      }, 60_000);

  /*
   * ON A BUSY PAGE, TOO: every list that puts older rows in above holds the reader in place whatever
   * order the page's frames and timers come in. A group's hold was let go a frame after its read
   * settled, and its lines were drawn on a zero-delay timer; on a busy page the frame came first and
   * the reader was pushed down by the whole page (CI run 48646095832, WebKit at a phone's width). Here
   * every zero-delay timer is made to wait out a frame, so that order is the only one there is.
   */
  const lists = [
    { kind: "a conversation with one Bot", query: "total=1000&delay=2500" },
    { kind: "a group", query: "screen=group" },
  ] as const;
  /** The view a transcript's column scrolls in, whatever draws it. */
  const COLUMN_VIEW = "div:has(> [data-transcript-column])";
  for (const engine of engines)
    for (const list of lists)
      test(`${list.kind} holds the reader in place as older rows go in above on a busy page, whose timers run after its frames, in ${engine}`, async () => {
        const page = await open(engine, "light", 390, list.query, {
          busy: true,
        });
        try {
          // Back to the top with the wheel, as a person does, until the older page is asked for.
          const box = await steadyBox(page.locator(COLUMN_VIEW));
          if (!box) throw new Error("no view");
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          const reading = page.locator('[data-older-messages="reading"]');
          for (
            let tries = 0;
            tries < 60 && (await reading.count()) === 0;
            tries += 1
          ) {
            await page.mouse.wheel(0, -3_000);
            await frames(page, 3);
          }
          await reading.waitFor();
          await settled(page, COLUMN_VIEW);
          const before = await firstLineInView(page);
          // The page lands, and is drawn above.
          await reading.waitFor({ state: "detached" });
          await still(page);
          const after = await lineTop(page, before.text);
          expect(Math.abs(after - before.top)).toBeLessThanOrEqual(4);
        } finally {
          await page.close();
        }
      }, 60_000);

  /*
   * OPENED AT ITS NEWEST LINE, IT STAYS AT THE VERY END WHILE THE LINES ABOVE GROW. A group landed at
   * its end once, as it opened, and then followed only a new line. Whatever grew above after that (the
   * stylesheet or a font arriving, a name read in late, a card drawn) pushed the end down out of view,
   * and the newest line sat under the box: found in the shared conversations end-to-end run, in
   * Chrome, one row short. Here the page is styled after its first lines are drawn, as the test always
   * does, and then every line grows, as a font arriving with taller lines does.
   */
  for (const engine of engines)
    for (const list of lists)
      test(`${list.kind} opened at its newest line stays at the very end as the lines above it grow, in ${engine}`, async () => {
        const page = await open(engine, "light", 390, list.query);
        /** How far the view is from the very end of the conversation. */
        const fromEnd = () =>
          page.evaluate((selector) => {
            const view = document.querySelector(selector) as HTMLElement;
            return view.scrollHeight - view.scrollTop - view.clientHeight;
          }, COLUMN_VIEW);
        try {
          await still(page);
          await settled(page, COLUMN_VIEW);
          const opened = await fromEnd();
          await page.addStyleTag({
            content: "[data-transcript-column] p { line-height: 2.5 }",
          });
          await still(page);
          await settled(page, COLUMN_VIEW);
          const grown = await fromEnd();
          await shoot(page, `long-grown-${engine}-${list.query}`);
          expect(opened).toBeLessThanOrEqual(1);
          expect(grown).toBeLessThanOrEqual(1);
        } finally {
          await page.close();
        }
      }, 60_000);
});
