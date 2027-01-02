import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { waitUntil } from "../../tests/support/wait-until";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { drawnBox, style, stylesheet } from "./page-style";
import { test } from "./renderer-crash";

/**
 * A Bot's work, folded in a real conversation in a real browser, and nothing else.
 *
 * Reported from OpenBot Cloud: asked for the day's top five articles on a news site, a Bot ran one
 * command, and the conversation drew it in a terminal card with every line it printed, so the answer
 * sat below a screen of raw output. Here the transcript the app draws holds a browsing run, three
 * commands on the Bot's computer, a Gmail run, a file the Bot sent, its answer and an approval it is
 * waiting for. The work is one folded line, as a run of tool steps is, commands and all; the file,
 * the answer and the approval are in view, whole, as before. The line opens to each step, and a
 * command's row to its terminal block. While a command runs, the line shimmers and names it. The
 * Computer panel's activity beside the conversation, the side rail, still shows every command with
 * what it printed. In the app's stylesheet, light and dark, at a laptop's width and a phone's:
 * nothing scrolls sideways.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/work-folded-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each state is saved as work-<state>-<engine>-<theme>-<width>.png.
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

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "work-folded-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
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
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Window = { width: number; height: number };

async function open(
  engine: string,
  theme: "light" | "dark",
  window: Window,
  state: "done" | "running" | "scroll",
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    // The finished conversation holds still for its picture; the running one shows its shimmer.
    reducedMotion: state === "running" ? "no-preference" : "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const early = state === "scroll" ? await stylesheet() : "";
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/work.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>${early}</style></head><body><div id="root"></div><script type="module" src="/work.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?state=${state}`);
  await page
    .getByRole("region", { name: "Conversation" })
    .waitFor({ timeout: 15_000 });
  if (state === "scroll") return page;
  // The work's one line, and beside it the side rail's commands. What the line holds is drawn only
  // once it is opened (`useDrawnOnceOpened`, tool-line.tsx, #2782).
  await page
    .locator("summary", {
      hasText: state === "done" ? WORK_LINE : "Running a command…",
    })
    .waitFor({ timeout: 15_000 });
  await page
    .locator('aside[aria-label="Computer activity"] section[aria-label="Ran"]')
    .first()
    .waitFor({ state: "attached", timeout: 15_000 });
  if (state === "done")
    await page
      .getByRole("region", { name: "Waiting for your approval" })
      .waitFor({ timeout: 15_000 });
  await style(page);
  return page;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

/** Whether what holds this element is a fold, and whether that fold is open. */
function foldOf(page: Page, selector: string) {
  return page.$$eval(selector, (elements) =>
    elements.map((element) => {
      const fold = element.closest("details");
      return fold ? (fold.open ? "open" : "folded") : "in view";
    }),
  );
}

const WINDOWS: Window[] = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

/** The line that folds the whole run of the Bot's work, by what it says. */
const WORK_LINE = "Worked through 7 steps";

describe.skipIf(!asked)("a Bot's work in a conversation", () => {
  for (const engine of engines)
    for (const window of WINDOWS)
      test(`reading the latest messages keeps an expanded step, the pending choice and the unsent form, in ${engine}, ${window.width}px`, async () => {
        const page = await open(engine, "light", window, "scroll");
        try {
          const work = page.locator('[data-slot="worked-for"] summary').first();
          const card = page.getByRole("region", {
            name: "Waiting for your approval",
          });
          const choice = page.getByRole("radio", { name: "Deny" });
          const field = page.getByRole("textbox", { name: "Project name" });
          await work.click();
          await card.locator("label", { has: choice }).click();
          await field.fill("June workshop");
          const formRow = await field.evaluate((el) =>
            el.closest("[data-message-id]")?.getAttribute("data-message-id"),
          );
          if (!formRow) throw new Error("The form has no message");
          await expectSettled(() => choice.isChecked()).toBe(true);
          await page.keyboard.press("ControlOrMeta+a");
          await expectSettled(() =>
            field.evaluate(
              (el) =>
                el instanceof HTMLInputElement &&
                el.selectionEnd === el.value.length &&
                el.selectionStart === 0,
            ),
          ).toBe(true);
          const rows = page.locator("[data-slot=message-scroller-item]");
          await expectSettled(async () => (await rows.count()) < 100).toBe(
            true,
          );
          const viewport = page.locator(
            '[data-slot="message-scroller-viewport"]',
          );
          const last = page.locator('[data-message-id="later-199"]');
          // On Linux WebKit a long wheel is split over frames. A size correction
          // as rows come into view can stop it short. Keep scrolling as the reader
          // would, then check the row is still visible after those measurements.
          const readAt = async (edge: "start" | "end", row: typeof last) => {
            await viewport.focus();
            await viewport.hover();
            await waitUntil(async () => {
              const atEdge = await viewport.evaluate(
                (el, edge) =>
                  edge === "start"
                    ? el.scrollTop <= 0
                    : el.scrollHeight - el.clientHeight - el.scrollTop <= 1,
                edge,
              );
              if (atEdge) return true;
              await page.mouse.wheel(0, edge === "start" ? -2000 : 2000);
              return false;
            }, `the ${edge} of the conversation`);
            await still(page, { heldReads: true });
            await expectSettled(() =>
              row.evaluate((el) => {
                const rect = el.getBoundingClientRect();
                const view = el
                  .closest('[data-slot="message-scroller-viewport"]')
                  ?.getBoundingClientRect();
                return (
                  !!view && rect.top >= view.top && rect.bottom <= view.bottom
                );
              }),
            ).toBe(true);
          };
          await readAt("end", last);
          await expectSettled(async () => (await rows.count()) < 100).toBe(
            true,
          );
          await readAt("start", work);
          await expectSettled(() =>
            work.evaluate((el) => el.closest("details")?.open),
          ).toBe(true);
          await expectSettled(() => choice.isChecked()).toBe(true);
          await expectSettled(() => field.inputValue()).toBe("June workshop");
          await field.scrollIntoViewIfNeeded();
          await shoot(page, `windowed-cards-${engine}-${window.width}`);
          // A closed disclosure and a submitted form can leave the window again.
          await work.click();
          await page.getByRole("button", { name: "Submit answers" }).click();
          await expectSettled(() => field.count()).toBe(0);
          await readAt("end", last);
          await expectSettled(() => work.count()).toBe(0);
          await expectSettled(() =>
            page.locator(`[data-message-id="${formRow}"]`).count(),
          ).toBe(0);
        } finally {
          await page.close();
        }
      }, 60_000);
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of WINDOWS) {
        const name = `${engine}-${theme}-${window.width}`;

        test(`is one folded line, commands and all, and everything for the person is in view, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window, "done");
          try {
            await shoot(page, `work-done-${name}`);
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            const conversation = page.getByRole("region", {
              name: "Conversation",
            });
            const rail = page.getByRole("complementary", {
              name: "Computer activity",
            });

            // The work: one line saying what was done, folded, with none of its detail on screen.
            const work = conversation.locator("summary", {
              hasText: WORK_LINE,
            });
            await expectSettled(() => work.count()).toBe(1);
            await expectSettled(() => work.isVisible()).toBe(true);
            // Folded, the line draws none of what it holds (`useDrawnOnceOpened`, #2782): no command's
            // card is out of a fold.
            expect(
              (
                await foldOf(
                  page,
                  'section[aria-label="Conversation"] section[aria-label="Ran a command"]',
                )
              ).filter((fold) => fold !== "folded"),
            ).toEqual([]);
            // No step has a line of its own: each is a row of that line, and folded with it.
            const rows = conversation.getByText("Ran a command", {
              exact: true,
            });
            for (const row of await rows.all())
              await expectSettled(() => row.isVisible()).toBe(false);
            // Nor is anything a command printed.
            for (const printed of [
              "debug: fetched page 20",
              "6 top-articles.csv",
            ]) {
              const output = conversation.getByText(printed);
              for (const shown of await output.all())
                await expectSettled(() => shown.isVisible()).toBe(false);
            }

            // The side rail still shows every command and what it printed, in full view.
            expect(
              await foldOf(
                page,
                'aside[aria-label="Computer activity"] section[aria-label="Ran"]',
              ),
            ).toEqual(["in view", "in view", "in view"]);
            for (const shown of [
              "debug: fetched page 20",
              "Wrote 5 rows to top-articles.csv",
              "6 top-articles.csv",
            ])
              await expectSettled(() =>
                rail.getByText(shown).first().isVisible(),
              ).toBe(true);

            // For the person: the answer, the file and the approval, whole and not behind a fold.
            await expectSettled(() =>
              page
                .getByText("The Price You Pay for Passion")
                .first()
                .isVisible(),
            ).toBe(true);
            expect(
              await foldOf(
                page,
                '[aria-label="File from the Bot: top-articles.csv"]',
              ),
            ).toEqual(["in view"]);
            await expectSettled(() =>
              page
                .getByRole("figure", {
                  name: "File from the Bot: top-articles.csv",
                })
                .isVisible(),
            ).toBe(true);
            expect(
              await foldOf(page, '[aria-label="Waiting for your approval"]'),
            ).toEqual(["in view"]);
            await expectSettled(() =>
              page
                .getByRole("region", { name: "Waiting for your approval" })
                .isVisible(),
            ).toBe(true);

            // Opened, the line lists each step, a command as one row naming what ran.
            await work.click();
            const commands = conversation.locator("summary", {
              hasText: "Ran a command",
            });
            await commands.first().waitFor();
            await style(page);
            await expectSettled(() => commands.count()).toBe(3);
            for (const row of await commands.all())
              await expectSettled(() => row.isVisible()).toBe(true);
            await shoot(page, `work-listed-${name}`);

            // And a command's row opens to its terminal block as it always was, inside the column.
            await conversation
              .locator("summary", { hasText: "wc -l top-articles.csv" })
              .click();
            await conversation
              .locator("summary", { hasText: "curl -s" })
              .click();
            const blocks = conversation.getByRole("region", {
              name: "Ran a command",
            });
            await blocks.first().waitFor();
            await style(page);
            const block = blocks.first();
            await expectSettled(() => block.isVisible()).toBe(true);
            await expectSettled(() => block.textContent()).toContain("Exit 0");
            await expectSettled(() =>
              block.getByText("debug: fetched page 20").isVisible(),
            ).toBe(true);
            await expectSettled(() =>
              conversation.getByText("6 top-articles.csv").isVisible(),
            ).toBe(true);
            for (const opened of await blocks.all()) {
              if (!(await opened.isVisible())) continue;
              const box = await drawnBox(opened);
              expect((box?.x ?? -1) >= 0).toBe(true);
              expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
                window.width + 0.5,
              );
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            await shoot(page, `work-opened-${name}`);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`shimmers on the work's line and names the command while it runs, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window, "running");
          try {
            // The rows' entrances over, and the band caught part-way across, for the picture.
            await page.evaluate(() =>
              Promise.all(
                document
                  .getAnimations()
                  .filter(
                    (animation) =>
                      animation.effect?.getComputedTiming().iterations !==
                        Number.POSITIVE_INFINITY &&
                      animation.timeline === document.timeline,
                  )
                  .map((animation) => animation.finished),
              ),
            );
            await page.evaluate(() => {
              for (const line of document.querySelectorAll(
                ".tool-line-running",
              ))
                for (const animation of line.getAnimations()) {
                  animation.pause();
                  animation.currentTime = 1000;
                }
            });
            await shoot(page, `work-running-${name}`);
            const conversation = page.getByRole("region", {
              name: "Conversation",
            });

            // One line for the turn, shimmering: what the Bot said last, or what its step is doing.
            const summary = conversation
              .locator('[data-slot="worked-for"][data-running] summary')
              .first();
            const line = summary.locator(".tool-line-running").first();
            await expectSettled(() => line.isVisible()).toBe(true);
            expect(
              await line.evaluate(
                (element) => getComputedStyle(element).animationName,
              ),
            ).toBe("tool-line-shimmer");
            // Nothing is drawn under it: the line says it, and opened, it lists it.
            await expectSettled(() =>
              conversation.getByRole("list", { name: "Working now" }).count(),
            ).toBe(0);
            // Opened, the command running now is one of its rows, named by what runs, shimmering.
            await summary.click();
            const work = conversation
              .locator('[data-slot="worked-for"]')
              .first();
            await expectSettled(() =>
              work
                .getByText("python3 save_csv.py top-articles.csv", {
                  exact: false,
                })
                .first()
                .isVisible(),
            ).toBe(true);
            await expectSettled(() =>
              work
                .locator(".tool-line-running", { hasText: "Running a command" })
                .first()
                .isVisible(),
            ).toBe(true);
            // What the commands printed stays behind the fold in the conversation.
            expect(
              (
                await foldOf(
                  page,
                  'section[aria-label="Conversation"] section[aria-label="Ran a command"]',
                )
              ).filter((fold) => fold !== "folded"),
            ).toEqual([]);
            await expectSettled(() =>
              conversation.getByText("debug: fetched page 20").isVisible(),
            ).toBe(false);
            // Beside it, the side rail shows what the first command printed.
            await expectSettled(() =>
              page
                .getByRole("complementary", { name: "Computer activity" })
                .getByText("debug: fetched page 20")
                .isVisible(),
            ).toBe(true);
          } finally {
            await page.close();
          }
        }, 90_000);
      }
});
