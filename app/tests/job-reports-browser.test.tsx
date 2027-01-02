import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  apiTask,
  DONE,
  HELD,
  heldTask,
  JOBS,
  PARTIAL,
  STOPPED,
} from "./job-reports.data";
import { still } from "./page-still";
import { measure, style } from "./page-style";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(30_000);

/**
 * A JOB'S REPORT, DRAWN: each report a reply in the incoming bubble, with the finished job's Inspect
 * work first among the reply's tools, as the design's quiet Subthread action measures: beside the
 * bubble a 29px square with its 16px glyph; to a finger, on the floating tray, 44px tall with its
 * "Subthread" label (the handoff's phone capture of the scene: the tray 113.5 by 46, 1px by 5px in,
 * so the action 103.5 by 44). Shown under the pointer, after a tap, and for the keyboard. A Stop's
 * receipt and outcome and a result that came back in part are drawn in their bubbles too.
 *
 * Drawn in a real browser from the real transcript and the app's stylesheet, in the new design,
 * light and dark, at a laptop's 1440 and a phone's 390 (with touch).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/job-reports-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each state is saved as job-reports-<state>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WINDOWS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const TASK_READ = /^\/api\/v2\/organizations\/[^/]+\/tasks\/([a-z-]+)$/;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "job-reports.fixture.tsx")],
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

let browser: Browser;
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser =
    process.env.OPENBOT_APP_ENGINES === "webkit"
      ? await playwright.webkit.launch()
      : await playwright.chromium.launch({ channel: "chromium" });
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  theme: Theme,
  window: { width: number; height: number },
  /** `held`: a job finished and another taken over (`heldHistory`); else the four jobs. */
  scene: "jobs" | "held" = "jobs",
) {
  const touch = window.width < 600;
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    hasTouch: touch,
    isMobile: touch,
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
    const read = TASK_READ.exec(path);
    if (read?.[1] === HELD.id && route.request().method() === "GET")
      return route.fulfill({ json: { task: heldTask() } });
    const job = read ? JOBS.find((one) => one.id === read[1]) : undefined;
    if (job && route.request().method() === "GET")
      return route.fulfill({ json: { task: apiTask(job) } });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" data-redesign style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/${scene === "held" ? "?scene=held" : ""}`);
  // A Stop's outcome replaces its receipt. Each job has one Inspect work link, in its own reply.
  await expectSettled(() =>
    page
      .locator("[data-slot=task-report] a[data-slot=quiet-thread]")
      .evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
  ).toEqual(
    (scene === "held" ? [...JOBS, HELD] : JOBS).map(
      (job) => `/channel/${job.thread}`,
    ),
  );
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** A job's report, by its job and shape. */
const report = (page: Page, task: string, shape?: string) =>
  page.locator(
    `[data-slot=task-report][data-task-id="${task}"]${shape ? `[data-shape="${shape}"]` : ":not([data-shape])"}`,
  );

/**
 * How many of the transcript's drawn rows would move if every row that draws nothing (no height)
 * were taken out: 0 when such rows take no room, whatever their shape. Read through `measure`, so a
 * page opened again is styled again first (the test's sheet is put on the page, and a reload drops it).
 */
function roomTakenByEmptyRows(page: Page): Promise<number> {
  return measure(
    page.locator("[data-slot=message-scroller-content]"),
    (content) => {
      const rows = [...content.children].filter(
        (row): row is HTMLElement =>
          row instanceof HTMLElement &&
          row.dataset.slot === "message-scroller-item" &&
          getComputedStyle(row).display !== "none",
      );
      const empty = rows.filter(
        (row) => row.getBoundingClientRect().height === 0,
      );
      const drawn = rows.filter((row) => !empty.includes(row));
      // From the column's own top, so a scroll the change makes doesn't read as a move.
      const tops = () => {
        const from = content.getBoundingClientRect().top;
        return drawn.map((row) =>
          Math.round(row.getBoundingClientRect().top - from),
        );
      };
      const before = tops();
      const was = empty.map((row) => row.style.display);
      for (const row of empty) row.style.display = "none";
      const after = tops();
      empty.forEach((row, index) => {
        row.style.display = was[index] ?? "";
      });
      return before.filter((top, index) => top !== after[index]).length;
    },
  );
}

/** Until the tools' row is drawn at this opacity: shown ("1") or hidden ("0"). */
async function opacityIs(tray: Locator, value: "0" | "1") {
  const row = await tray.elementHandle();
  await tray
    .page()
    .waitForFunction(
      ([element, wanted]) =>
        element instanceof Element &&
        getComputedStyle(element).opacity === wanted,
      [row, value] as const,
    );
}

/** The region a report and its floating tray take, for its picture. */
async function shootAround(page: Page, target: Locator, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  const box = await steadyBox(target);
  if (!box) throw new Error(`no box for ${name}`);
  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  const top = Math.max(0, box.y - 70);
  await page.screenshot({
    path: join(shots, `${name}.png`),
    clip: {
      x: 0,
      y: top,
      width: viewport.width,
      height: Math.min(viewport.height - top, box.height + 110),
    },
  });
}

describe.skipIf(!asked)("a job's report in the new design", () => {
  for (const theme of THEMES)
    for (const window of WINDOWS)
      test(`is a reply with Inspect work in its tools, in ${theme}, at ${window.width}px`, async () => {
        const page = await open(theme, window);
        const at = `${theme}-${window.width}`;
        const touch = window.width < 600;
        try {
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(shots, `job-reports-page-${at}.png`),
              fullPage: true,
            });
          }
          // A full-size composer stretched the phone page to 592px and scaled the tools down.
          await expectSettled(() =>
            page.evaluate(() => document.documentElement.scrollWidth),
          ).toBe(window.width);
          // The succeeded jobs' links are gone; the failed and the stopped one's stay.
          expect(
            await page
              .locator("[data-slot=hand-row]")
              .evaluateAll((rows) =>
                rows.map((row) => row.getAttribute("data-state")),
              ),
          ).toEqual(["failed", "stopped"]);

          // The result: its words in the bubble, its tools hidden until wanted.
          const result = report(page, DONE.id);
          await result.scrollIntoViewIfNeeded();
          const tray = result.locator("[data-reply-actions]");
          await page.mouse.move(0, 0);
          await opacityIs(tray, "0");
          const words = result.locator("[data-reply-bubble] p").first();
          if (touch) await words.tap();
          else await result.hover();
          await opacityIs(tray, "1");
          const inspect = tray.locator("a[data-slot=quiet-thread]");
          const drawn = await measure(inspect, (link) => {
            const box = link.getBoundingClientRect();
            const label = link.querySelector("[data-slot=quiet-thread-label]");
            const glyph = link.querySelector("svg")?.getBoundingClientRect();
            return {
              name: link.getAttribute("aria-label"),
              first: link.parentElement?.firstElementChild === link,
              width: Math.round(box.width * 2) / 2,
              height: Math.round(box.height),
              glyph: Math.round(glyph?.width ?? 0),
              label: label ? getComputedStyle(label).display !== "none" : false,
            };
          });
          expect(drawn.name).toBe(`Subthread: Inspect work: ${DONE.title}`);
          expect(drawn.first).toBe(true);
          expect(drawn.glyph).toBe(16);
          if (touch) {
            // The handoff's phone capture: 44px tall, "Subthread" beside the glyph, 103.5px wide.
            expect(drawn.height).toBe(44);
            expect(drawn.label).toBe(true);
            expect(Math.abs(drawn.width - 103.5)).toBeLessThanOrEqual(3);
          } else {
            // Beside the bubble: the tools' 29px square, its label unseen.
            expect(drawn).toMatchObject({
              width: 29,
              height: 29,
              label: false,
            });
          }
          await shootAround(page, result, `job-reports-result-tray-${at}`);

          if (!touch) {
            // The keyboard reaches it, and the tools come out for it.
            await page.mouse.move(0, 0);
            await opacityIs(tray, "0");
            await page.keyboard.press("Shift");
            await inspect.focus();
            await opacityIs(tray, "1");
            await page.evaluate(() =>
              (document.activeElement as HTMLElement | null)?.blur(),
            );
          }

          // A Stop is one reply with the Stop mark: its outcome, in place of its receipt.
          const received = report(page, STOPPED.id, "stop-received");
          const outcome = report(page, STOPPED.id, "stop");
          await outcome.scrollIntoViewIfNeeded();
          await page.mouse.move(0, 0);
          // at once: the history is fixed and every job was read before `open` returned.
          expect(await received.count()).toBe(0);
          // at once: as above.
          expect(
            await outcome
              .locator("[data-slot=stop-receipt]")
              .getAttribute("data-state"),
          ).toBe("outcome");
          await shootAround(
            page,
            page
              .locator("[data-slot=task-report]")
              .filter({ has: page.locator("[data-slot=stop-receipt]") })
              .first(),
            `job-reports-stop-${at}`,
          );
          const outcomeBubble = outcome
            .locator("[data-reply-bubble] p")
            .first();
          if (touch) await outcomeBubble.tap();
          else await outcome.hover();
          await opacityIs(outcome.locator("[data-reply-actions]"), "1");
          await shootAround(
            page,
            outcome,
            `job-reports-stop-outcome-tray-${at}`,
          );

          // A result that came back in part, in its bubble with its tools.
          const partial = report(page, PARTIAL.id, "partial");
          await partial.scrollIntoViewIfNeeded();
          await page.mouse.move(0, 0);
          if (touch)
            await partial.locator("[data-reply-bubble] p").first().tap();
          else await partial.hover();
          await opacityIs(partial.locator("[data-reply-actions]"), "1");
          // at once: its tray is already shown, so its one bubble is drawn.
          expect(await partial.locator("[data-reply-bubble]").count()).toBe(1);
          await shootAround(page, partial, `job-reports-partial-${at}`);
        } finally {
          await page.close();
        }
      }, 120_000);

  /*
   * SEEN IN REAL USE, in the main chat: a job the person took over read "Stopped",
   * its take-over word sat in a Stop's receipt, and a finished job's link, gone, left an empty item
   * between the rows (a blank gap of two of the transcript's 24px gaps). Held is no Stop, and an item
   * that draws nothing takes no room, whatever shape its emptiness has, when opened and after a reload.
   */
  for (const theme of THEMES)
    for (const window of WINDOWS)
      test(`a job taken over reads held, never stopped, and a finished job's row leaves no gap, in ${theme}, at ${window.width}px`, async () => {
        const page = await open(theme, window, "held");
        const at = `${theme}-${window.width}`;
        try {
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(shots, `job-reports-held-page-${at}.png`),
              fullPage: true,
            });
          }
          const reads = async () => ({
            rows: await page
              .locator("[data-slot=hand-row]")
              .evaluateAll((rows) =>
                rows.map((row) => ({
                  held: row.hasAttribute("data-job-held"),
                  state: row.getAttribute("data-state"),
                })),
              ),
            // The stopped job's receipt only: none for the held one.
            receipts: await page
              .locator(
                `[data-slot=task-report][data-task-id="${HELD.id}"] [data-slot=stop-receipt]`,
              )
              .count(),
            shape: await report(page, HELD.id, "held").count(),
            roomTaken: await roomTakenByEmptyRows(page),
          });
          const held = {
            // The finished jobs' links are gone; the held one's state says the person holds it.
            rows: [
              { held: false, state: "failed" },
              { held: false, state: "stopped" },
              { held: true, state: "held" },
            ],
            receipts: 0,
            shape: 1,
            // The done and the partial job's calls, and the more passed on to the done job, draw
            // nothing and take no room.
            roomTaken: 0,
          };
          await expectSettled(reads).toEqual(held);
          // Opened again: the same, held and never Stopped, and no room kept for what draws nothing.
          await page.reload();
          await expectSettled(reads).toEqual(held);
        } finally {
          await page.close();
        }
      }, 120_000);
});
