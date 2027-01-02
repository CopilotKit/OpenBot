import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { PLACE_GONE } from "../src/lib/channels/show-in-chat";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { stylesheet } from "./page-style";
import { test } from "./renderer-crash";

/**
 * A conversation opened at one of its messages (`conversationAt`, `#message-<id>`), in a real
 * browser, through the real transcript: the message is far back, so older pages are read until it is
 * drawn; then it is in view, marked as the new design marks it and focused, and a reply arriving at
 * the end doesn't move the view off it. A message that isn't in the conversation is said to be gone,
 * and the conversation stays at its end. At a phone's width and a desktop's, light and dark.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/conversation-at-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each landing is saved there.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const VIEWPORT = "[data-slot=message-scroller-viewport]";
const WIDTHS = [390, 1440] as const;
const THEMES = ["light", "dark"] as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "conversation-at-browser.fixture.tsx")],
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

let browser: Browser | undefined;
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  browser =
    process.env.OPENBOT_APP_ENGINES === "webkit"
      ? await playwright.webkit.launch()
      : await playwright.chromium.launch({ channel: "chromium" });
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

/**
 * The transcript, styled from the classes its own files name before it is drawn, as the app is:
 * where the rows fall decides how many older pages are read and where the landing puts the row.
 */
async function open(
  theme: (typeof THEMES)[number],
  width: number,
  at: string,
  query = "",
): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const early = await stylesheet(
    [
      "src/components/channels/chat-transcript.tsx",
      "src/components/channels/conversation-columns.tsx",
      "src/components/channels/message-tools.tsx",
      "src/components/channels/transcript-rail.tsx",
      "src/components/channels/transcript-window.tsx",
      "src/components/ui/message-scroller.tsx",
      "src/components/ui/bubble.tsx",
      "src/components/ui/toast.tsx",
      "tests/conversation-at-browser.fixture.tsx",
    ].flatMap((file) =>
      readFileSync(join(APP, file), "utf8").split(/[\s"'`{}]+/),
    ),
  );
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" data-redesign="" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>${early}</style></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
    });
  });
  // A stated moment: the rows' day labels and times never depend on when the test runs.
  await page.clock.setFixedTime(new Date("2026-12-15T12:00:00Z"));
  await page.goto(`${ORIGIN}/?at=${encodeURIComponent(at)}${query}`);
  await page
    .locator(query.includes("from=artifact") ? "a" : "[data-message-id]")
    .first()
    .waitFor({ timeout: 15_000 });
  return page;
}

/** The marked row's id, or null while none is marked. */
function markedId(page: Page) {
  return page.evaluate(
    () =>
      document
        .querySelector<HTMLElement>('[data-shown-in-chat=""]')
        ?.closest<HTMLElement>("[data-message-id]")?.dataset.messageId ?? null,
  );
}

/** Where a row sits in the view: its top below the view's, its bottom above the view's. */
function placeOf(page: Page, id: string) {
  return page.evaluate(
    ([selector, wanted]) => {
      const view = document.querySelector(selector) as HTMLElement;
      const row = view.querySelector(
        `[data-message-id="${CSS.escape(wanted)}"]`,
      );
      if (!row) return null;
      const outer = view.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return {
        top: Math.round(box.top - outer.top),
        inView: box.top >= outer.top && box.bottom <= outer.bottom,
        fromEnd: Math.round(
          view.scrollHeight - view.scrollTop - view.clientHeight,
        ),
      };
    },
    [VIEWPORT, id] as const,
  );
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

describe.skipIf(!asked)("a conversation opened at a message", () => {
  for (const [at, loaded] of [
    ["", 100],
    ["m121", 500],
  ] as const)
    test(`Select All from the page body includes all ${loaded} loaded messages and keeps them copyable`, async () => {
      const page = await open("light", 1440, at);
      try {
        if (at) await expectSettled(() => markedId(page)).toBe(at);
        await still(page);
        await page.evaluate(() => {
          if (document.activeElement instanceof HTMLElement)
            document.activeElement.blur();
        });
        await expectSettled(() =>
          page.evaluate(() => document.activeElement === document.body),
        ).toBe(true);
        await page.keyboard.press("ControlOrMeta+a");
        await expectSettled(() =>
          page.evaluate(() => {
            const selection = getSelection();
            const rows = document.querySelectorAll("[data-message-id]");
            return [...rows].filter((row) => selection?.containsNode(row, true))
              .length;
          }),
        ).toBe(loaded);
        await page.evaluate(() => getSelection()?.removeAllRanges());
        await page.keyboard.press("Escape");
        await expectSettled(
          async () => (await page.locator("[data-message-id]").count()) < 100,
        ).toBe(true);
      } finally {
        await page.close();
      }
    }, 60_000);

  test("Jump to latest stays at the end after the window measures short replies", async () => {
    const page = await open("light", 1440, "m301");
    try {
      await expectSettled(() => markedId(page)).toBe("m301");
      const view = page.locator(VIEWPORT);
      await view.focus();
      await page.keyboard.press("Shift");
      await expectSettled(() => markedId(page)).toBe(null);
      await still(page);
      await page
        .locator("[data-slot=message-scroller-button][data-active=true]")
        .click();
      await expectSettled(() => view.getAttribute("data-following")).toBe(
        "true",
      );
      const gaps: number[] = [];
      for (const id of ["m599", "new0", "new1", "new2"]) {
        if (id !== "m599") await page.evaluate(() => window.addReply());
        await page.locator(`[data-message-id="${id}"]`).waitFor();
        await still(page);
        gaps.push((await placeOf(page, id))?.fromEnd ?? Infinity);
      }
      await shoot(page, "jump-short-replies");
      expect(Math.max(...gaps)).toBeLessThanOrEqual(2);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("moving back through replies keeps the focused control visible as tall rows are measured", async () => {
    const page = await open("light", 390, "m451", "&main&reports");
    try {
      await expectSettled(() => markedId(page)).toBe("m451");
      await page.keyboard.press("Shift");
      await expectSettled(() => markedId(page)).toBe(null);
      await page
        .locator('[data-message-id="m451"] [data-reply-actions] button')
        .first()
        .focus();
      await still(page);
      await expectSettled(() => placeOf(page, "m427")).toBeNull();
      const view = page.locator(VIEWPORT);
      const current = () =>
        view.evaluate((el) => {
          const active = document.activeElement;
          const id =
            active?.closest<HTMLElement>("[data-message-id]")?.dataset
              .messageId;
          const box = active?.getBoundingClientRect();
          const outer = el.getBoundingClientRect();
          return {
            id,
            visible: !!box && box.top < outer.bottom && box.bottom > outer.top,
          };
        });
      // Holding Shift+Tab can reach the next row before the scroll event
      // for the last one. Pause where the browser needs to recover focus.
      for (let i = 0; i < 80; i++) {
        await page.keyboard.press("Shift+Tab");
        const focus = await current();
        if (!focus.visible) {
          await still(page);
          await expectSettled(current).toEqual({ id: focus.id, visible: true });
        }
        if (focus.id === "m427") break;
      }
      await still(page);
      await expectSettled(current).toEqual({ id: "m427", visible: true });
      await shoot(page, "keyboard-tall-replies");
      // Leaving focus on a control must not prevent deliberate scrolling.
      await view.hover();
      await page.mouse.wheel(0, 6000);
      await expectSettled(current).toEqual({ id: "m427", visible: false });
      await still(page);
      await expectSettled(current).toEqual({ id: "m427", visible: false });
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Show in chat settles between tall reports without scrolling back and forth", async () => {
    const page = await open("light", 390, "", "&main&reports&loaded");
    try {
      await still(page);
      const view = page.locator(VIEWPORT);
      // Jump across unmeasured reports. The mark can stay perfectly centred
      // even as the scroller adds and removes the same rows on every frame.
      for (const id of ["m367", "m303", "m223", "m135", "m103"]) {
        const loop = await view.evaluate(async (el, id) => {
          window.revealMessage(id);
          const mark = `[data-message-id="${id}"][data-shown-in-chat]`;
          const offsets: number[] = [];
          let quiet = 0;
          while (quiet < 3) {
            await new Promise<number>(requestAnimationFrame);
            if (!el.querySelector(mark)) continue;
            const top = Math.round(el.scrollTop);
            if (offsets.at(-1) === top) {
              quiet++;
              continue;
            }
            quiet = 0;
            offsets.push(top);
            // Allow corrections as sizes arrive. A third visit to the
            // same position without user input is a scroll loop.
            if (offsets.filter((offset) => offset === top).length >= 3)
              return offsets;
          }
          return [];
        }, id);
        expect(loop).toEqual([]);
        await still(page);
        await expectSettled(async () => (await placeOf(page, id))?.inView).toBe(
          true,
        );
      }
      await shoot(page, "show-in-chat-between-reports");
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the long rail keeps keyboard focus, previews turns and jumps to an unmounted message", async () => {
    const page = await open("light", 1440, "m121", "&main");
    try {
      await expectSettled(() => markedId(page)).toBe("m121");
      const rail = page.getByRole("navigation", { name: "Turns" });
      const current = rail.locator("[aria-current=true]");
      await current.waitFor();
      const marks = rail.getByRole("button");
      await expectSettled(async () => (await marks.count()) < 100).toBe(true);
      await expectSettled(() => placeOf(page, "m570")).toBeNull();
      await current.focus();
      const first = await current.getAttribute("data-turn");
      const focused = () =>
        page.evaluate(() => document.activeElement?.getAttribute("data-turn"));
      await page.keyboard.press("End");
      const target = rail.locator("[data-turn=m570]");
      await target.waitFor();
      await expectSettled(focused).toBe(first);
      await target.focus();
      await page.locator("[data-slot=rail-preview]").waitFor();
      await page.keyboard.press("Enter");
      await expectSettled(
        async () => (await placeOf(page, "m570"))?.inView,
      ).toBe(true);
      await expectSettled(focused).toBe("m570");
      await expectSettled(async () => {
        const id = await current.getAttribute("data-turn");
        return id !== null && (await placeOf(page, id))?.inView;
      }).toBe(true);
      await expectSettled(async () => (await marks.count()) < 100).toBe(true);
      await shoot(page, "rail-windowed");
    } finally {
      await page.close();
    }
  }, 60_000);

  for (const width of WIDTHS)
    test(`four pages back, the transcript holds a bounded window and keeps focus, selection and the live tail (${width}px)`, async () => {
      const page = await open(
        "dark",
        width,
        "m121",
        width === 1440 ? "&main" : "",
      );
      try {
        await expectSettled(() => markedId(page)).toBe("m121");
        await expectSettled(
          async () => (await placeOf(page, "m121"))?.inView,
        ).toBe(true);
        const rows = page.locator("[data-slot=message-scroller-item]");
        await expectSettled(async () => (await rows.count()) < 100).toBe(true);
        await expectSettled(() => page.evaluate(() => window.olderReads)).toBe(
          4,
        );
        const focus = page.locator('[data-message-id="m121"]');
        await still(page);
        // A last correction from the earlier page can reach the end just after the
        // landing. It is not the reader leaving the marked message to follow replies.
        const view = page.locator(VIEWPORT);
        await view.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        await still(page);
        await expectSettled(
          async () => (await placeOf(page, "m121"))?.inView,
        ).toBe(true);
        await expectSettled(() => view.getAttribute("data-following")).toBe(
          "false",
        );
        const before = await placeOf(page, "m121");
        if (!before) throw new Error("Missing addressed message");
        await page.evaluate(() => window.addReply());
        await page
          .locator('[data-message-id="new0"]')
          .waitFor({ state: "attached" });
        const tail = page.locator('[data-message-id="new0"]');
        const height = await tail.evaluate((row) => row.clientHeight);
        await page.evaluate(() => window.growReply());
        await expectSettled(
          async () => (await tail.evaluate((row) => row.clientHeight)) > height,
        ).toBe(true);
        expect(
          Math.abs(
            ((await placeOf(page, "m121"))?.top ?? Infinity) - before.top,
          ),
        ).toBeLessThanOrEqual(2);
        // A real wheel releases Show in chat. Linux WebKit can stop a large wheel
        // short of the next history request, so move the scrollbar to the start.
        await view.hover();
        await page.mouse.wheel(0, -1);
        await expectSettled(() => markedId(page)).toBe(null);
        await view.evaluate((element) => {
          element.scrollTop = 0;
        });
        await expectSettled(() => page.evaluate(() => window.olderReads)).toBe(
          5,
        );
        await expectSettled(
          async () => (await placeOf(page, "m100"))?.inView,
        ).toBe(true);
        await expectSettled(async () => (await rows.count()) < 100).toBe(true);
        await expectSettled(() =>
          focus.evaluate((el) => el.contains(document.activeElement)),
        ).toBe(true);
        // A selection remains copyable even when its first line would scroll out of the window.
        const selected = await page
          .locator('[data-message-id="m100"]')
          .evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const selection = getSelection();
            if (!selection) throw new Error("No selection");
            selection.removeAllRanges();
            selection.addRange(range);
            return selection.toString();
          });
        expect(selected.length).toBeGreaterThan(0);
        await page.mouse.wheel(0, 12000);
        await expectSettled(
          async () => (await placeOf(page, "m100"))?.inView,
        ).toBe(false);
        await expectSettled(() =>
          page.evaluate(() => getSelection()?.toString()),
        ).toBe(selected);
        await page.evaluate(() => getSelection()?.removeAllRanges());
        const jump = page.locator(
          "[data-slot=message-scroller-button][data-active=true]",
        );
        await jump.focus();
        await page.keyboard.press("Enter");
        await expectSettled(
          async () => ((await placeOf(page, "new0"))?.fromEnd ?? Infinity) <= 2,
        ).toBe(true);
        const taller = await tail.evaluate((row) => row.clientHeight);
        await page.evaluate(() => window.growReply());
        await expectSettled(
          async () => (await tail.evaluate((row) => row.clientHeight)) > taller,
        ).toBe(true);
        await expectSettled(
          async () => ((await placeOf(page, "new0"))?.fromEnd ?? Infinity) <= 2,
        ).toBe(true);
        await expectSettled(() =>
          page.evaluate(() =>
            document.activeElement?.getAttribute("data-slot"),
          ),
        ).toBe("message-scroller-viewport");
        await expectSettled(async () => (await rows.count()) < 100).toBe(true);
        // Native Find can still reach an earlier page that has scrolled out of the window.
        await page.keyboard.press("Control+f");
        await page
          .locator('[data-message-id="m364"]')
          .waitFor({ state: "attached" });
        await page.keyboard.press("Escape");
        await expectSettled(async () => (await rows.count()) < 100).toBe(true);
      } finally {
        await page.close();
      }
    }, 90_000);
  for (const width of WIDTHS)
    for (const theme of THEMES)
      test(`lands on it, marks it and stays there (${width}px, ${theme})`, async () => {
        // A Bot's answer four older pages back: 100 are held as it opens.
        const page = await open(theme, width, "m121");
        try {
          await expectSettled(() => markedId(page)).toBe("m121");
          await expectSettled(
            async () => (await placeOf(page, "m121"))?.inView,
          ).toBe(true);
          // Focused, so a screen reader reads the message it landed on.
          await expectSettled(() =>
            page.evaluate(
              () =>
                document.activeElement?.closest<HTMLElement>(
                  "[data-message-id]",
                )?.dataset.messageId ?? null,
            ),
          ).toBe("m121");
          // The new design's mark: an outline, not the old ring drawn after it.
          await expectSettled(() =>
            page.evaluate(() => {
              const marked = document.querySelector('[data-shown-in-chat=""]');
              return marked ? getComputedStyle(marked).outlineStyle : null;
            }),
          ).toBe("solid");
          // The mark arrives before the rows around it have finished measuring.
          // Measure the same settled landing with or without screenshots enabled.
          await still(page);
          await shoot(page, `landed-${width}-${theme}`);
          await expectSettled(
            async () => (await placeOf(page, "m121"))?.top,
          ).not.toBeNull();
          const before = await placeOf(page, "m121");
          if (!before) throw new Error("no landed row");
          // A reply arrives at the end while the person reads: the view stays on the message.
          await page.evaluate(() => window.addReply());
          await page
            .locator('[data-message-id="new0"]')
            .waitFor({ state: "attached" });
          await expectSettled(async () => {
            const now = await placeOf(page, "m121");
            return now !== null && Math.abs(now.top - before.top) <= 2;
          }).toBe(true);
          await expectSettled(
            async () => ((await placeOf(page, "m121"))?.fromEnd ?? 0) > 100,
          ).toBe(true);
        } finally {
          await page.close();
        }
      }, 90_000);

  test("a person's own message in the main chat is marked on its bubble", async () => {
    const page = await open("light", 1440, "m120", "&main");
    try {
      await expectSettled(() => markedId(page)).toBe("m120");
      await expectSettled(() =>
        page.evaluate(() => {
          const bubble = document.querySelector(
            '[data-shown-in-chat=""] [data-slot="bubble"][data-align="end"] [data-slot="bubble-content"]',
          );
          return bubble ? getComputedStyle(bubble).outlineStyle : null;
        }),
      ).toBe("solid");
      // Its focused row draws no ring of its own round the whole width: the bubble's mark is it.
      await expectSettled(() =>
        page.evaluate(() => {
          const row = document.querySelector('[data-shown-in-chat=""]');
          return row && row === document.activeElement
            ? getComputedStyle(row).outlineStyle
            : null;
        }),
      ).toBe("none");
      await shoot(page, "landed-own-1440-light");
    } finally {
      await page.close();
    }
  }, 90_000);

  /*
   * REGRESSION (staging, 1 Jan 2027). A task's artifact, Show in conversation: the subthread opened
   * at `#message-<id>`, said "This message is no longer in the conversation" with the artifact's card
   * on screen, and marked nothing. The artifact's source is the Bot's message that called the tool;
   * a message that only calls tools has no row named by its id (each call is a row of its own), so
   * it was looked for by an id nothing was drawn with. And a conversation opened again on its kept
   * copy decided "gone" from that copy, before its history was in.
   */
  for (const kept of [false, true])
    test(`a task's artifact, Show in conversation, lands on the call that made it and marks it${kept ? " (opened on its kept copy)" : ""}`, async () => {
      const page = await open(
        "light",
        1440,
        "",
        `&from=artifact${kept ? "&kept=1" : ""}`,
      );
      try {
        await page.getByRole("link", { name: "Show in conversation" }).click();
        await expectSettled(async () =>
          /call_artifact/.test((await markedId(page)) ?? ""),
        ).toBe(true);
        const marked = (await markedId(page)) ?? "";
        await expectSettled(
          async () => (await placeOf(page, marked))?.inView,
        ).toBe(true);
        // The reply under it has arrived, and still nothing says the message is gone.
        await page
          .locator('[data-message-id="msg_reply"]')
          .waitFor({ state: "attached" });
        await expectSettled(() => page.getByText(PLACE_GONE).count()).toBe(0);
        await shoot(page, `artifact-landed${kept ? "-kept" : ""}-1440-light`);
      } finally {
        await page.close();
      }
    }, 90_000);

  for (const width of WIDTHS)
    test(`a message that isn't there is said to be gone, and it stays at the end (${width}px)`, async () => {
      const page = await open("light", width, "never-said");
      try {
        // Every older page is read looking for it, and then it is said.
        await expectSettled(() => page.getByText(PLACE_GONE).count()).toBe(1);
        await expectSettled(() => page.evaluate(() => window.olderReads)).toBe(
          5,
        );
        await expectSettled(() => markedId(page)).toBeNull();
        await expectSettled(
          async () => ((await placeOf(page, "m599"))?.fromEnd ?? 999) <= 2,
        ).toBe(true);
        await shoot(page, `gone-${width}-light`);
      } finally {
        await page.close();
      }
    }, 90_000);
});
