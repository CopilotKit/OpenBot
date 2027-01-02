import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { style } from "./page-style";
import { test } from "./renderer-crash";

/**
 * A WORKED FINDING'S SUBTHREAD, IN A REAL BROWSER, BESIDE THE DESIGN'S `fix` SCENE.
 *
 * Found on staging's E2E (1 Jan 2027): the subthread Work on it made opened empty, "New subthread"
 * with the Bot's intro. It opens on the finding now, drawn from the app's own line for the item that
 * the server keeps at the top of the subthread (bundled from the fixture beside this file, with the
 * app's stylesheet as the app builds it), measured against the prototype's CSS:
 *
 * - "Found by a proactive check", centred, the context line's control (`.contextLine .act`: 12px,
 *   weight 450, 17px lines, 5px by 7px), 20px above the finding;
 * - the finding's words as its Bot's message;
 * - what the Bot was asked, "sent by Ledger", 36px under them on a laptop and 27px on a phone (the
 *   prototype's reply then outgoing message), its byline 12px;
 * - the Bot's answer after it.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/finding-subthread-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as finding-subthread-<engine>-<theme>-<width>.png.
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
const THEMES = ["light", "dark"] as const;
const WINDOWS = [
  { width: 390, height: 844, gap: 27 },
  { width: 1440, height: 900, gap: 36 },
];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "finding-subthread-layout.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [marksPlugin],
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

async function open(
  engine: string,
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
  scene:
    | "answered"
    | "failed"
    | "refused"
    | "helper"
    | "itemfailed" = "answered",
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: window.width, height: window.height },
    colorScheme: theme,
    reducedMotion: "reduce",
    hasTouch: window.width < 600,
  });
  // One stated moment, never the real one; its timers run as usual.
  await page.clock.setFixedTime(new Date("2026-12-30T12:00:00"));
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}" data-redesign=""><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/${scene === "answered" ? "" : `?scene=${scene}`}`);
  if (scene === "helper") {
    await page.getByText("Doors open at 7:30 pm").waitFor();
    await style(page);
    await page.evaluate(() => document.fonts.ready);
    await still(page);
    return page;
  }
  await page.getByRole("group", { name: "Sent by Ledger" }).waitFor();
  await page
    .getByRole("link", { name: "Found by a proactive check" })
    .waitFor();
  if (scene !== "answered")
    await page.getByRole("button", { name: "Try again" }).waitFor();
  if (scene !== "failed" && scene !== "itemfailed")
    await page.getByText("Nothing else in the document").waitFor();
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** Until nothing on the page is moving: the stylesheet lands after the first paint. */
async function still(page: Page) {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== "running" ||
          animation.timeline !== document.timeline ||
          animation.effect?.getComputedTiming().endTime ===
            Number.POSITIVE_INFINITY,
      ),
  );
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

describe.skipIf(!asked)("a worked finding's subthread", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS)
        test(`opens on the finding as the design's fix scene does, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          try {
            await shoot(
              page,
              `finding-subthread-${engine}-${theme}-${window.width}`,
            );
            const drawn = await page.evaluate(() => {
              const box = (element: Element | null) =>
                element?.getBoundingClientRect() ?? new DOMRect();
              const line = document.querySelector(
                '[data-slot="finding-context-line"]',
              );
              const found = line?.querySelector("a") ?? null;
              const words = document.querySelector(
                '[data-slot="finding-words"]',
              );
              const lastWords = words?.lastElementChild ?? words;
              const sent = document.querySelector('[data-slot="sent-text"]');
              if (!sent) throw new Error("Missing Bot request");
              const by = document.querySelector('[data-slot="sent-by"]');
              const answer = document.querySelector(
                '[data-message-id="answer"]',
              );
              const style = found ? getComputedStyle(found) : null;
              return {
                href: found?.getAttribute("href"),
                font: style?.fontSize,
                weight: style?.fontWeight,
                lineHeight: style?.lineHeight,
                padding: style?.padding,
                centred: Math.abs(
                  box(found).left +
                    box(found).width / 2 -
                    (box(words).left + box(words).width / 2),
                ),
                toWords: Math.round(box(words).top - box(line).bottom),
                toAsk: Math.round(box(sent).top - box(lastWords).bottom),
                askRight: Math.round(box(words).right - box(sent).right),
                requestFill: getComputedStyle(sent).backgroundColor,
                answerBubble: !!answer?.querySelector("[data-reply-bubble]"),
                byFont: by ? getComputedStyle(by).fontSize : null,
                answerAfter: box(answer).top >= box(by).bottom,
                inside:
                  box(found).left >= 0 &&
                  box(sent).right <= innerWidth &&
                  box(words).right <= innerWidth,
              };
            });
            expect(drawn.href).toBe("/bots/ledger/proactivity");
            expect(drawn.font).toBe("12px");
            expect(drawn.weight).toBe("450");
            expect(drawn.lineHeight).toBe("17px");
            expect(drawn.padding).toBe("5px 7px");
            expect(drawn.centred).toBeLessThanOrEqual(1);
            expect(drawn.toWords).toBe(20);
            expect(drawn.toAsk).toBe(window.gap);
            expect(Math.abs(drawn.askRight)).toBeLessThanOrEqual(1);
            expect(drawn.requestFill).not.toBe("rgba(0, 0, 0, 0)");
            expect(drawn.answerBubble).toBe(false);
            expect(drawn.byFont).toBe("12px");
            expect(drawn.answerAfter).toBe(true);
            expect(drawn.inside).toBe(true);
          } finally {
            await page.close();
          }
        }, 90_000);
});

/*
 * FOUND ON STAGING (1.5, candidate 290, 2 Jan 2027): a helper's thread opened with "sent by General
 * Assistant to OpenBot" under "General Assistant is driving". "OpenBot" was the agent General Assistant
 * runs the work on, named as if another Bot had been sent it. The request is sent by the Bot that
 * handed the work out and does it, in its finish, leading back to the conversation that asked, and
 * names nobody else (lib/tasks/opened-by.ts).
 */
describe.skipIf(!asked)("a helper's thread", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS)
        test(`opens with the request sent by the Bot that handed it out and does it, never its agent, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window, "helper");
          try {
            await shoot(
              page,
              `helper-thread-${engine}-${theme}-${window.width}`,
            );
            const group = page.getByRole("group", {
              name: "Sent by General Assistant",
            });
            await group.waitFor();
            const drawn = await page.evaluate(() => {
              const box = (element: Element | null) =>
                element?.getBoundingClientRect() ?? new DOMRect();
              const all = document.querySelectorAll(
                '[data-slot="sent-by-bot"]',
              );
              const sent = all[0] ?? null;
              const by = sent?.querySelector('[data-slot="sent-by"]') ?? null;
              const back = by?.querySelector("a") ?? null;
              return {
                requests: all.length,
                line: by?.textContent?.trim(),
                href: back?.getAttribute("href"),
                finish: sent?.getAttribute("data-finish"),
                agentNamed: document.querySelector('[data-slot="task-agent"]'),
                inside: box(by).left >= 0 && box(by).right <= innerWidth,
                oneLine: box(by).height <= 20,
              };
            });
            expect(drawn.requests).toBe(1);
            expect(drawn.line).toBe("sent by General Assistant");
            expect(drawn.href).toBe("/channel/main_general");
            expect(drawn.finish).toBe("sky");
            expect(drawn.agentNamed).toBeNull();
            expect(drawn.inside).toBe(true);
            expect(drawn.oneLine).toBe(true);
          } finally {
            await page.close();
          }
        }, 90_000);
});

/*
 * FOUND ON STAGING (1.5, E2E 277): a finding's subthread whose turn never named the finding opened as
 * an empty new subthread with the Bot's starter. Headed by the finding from its task's link, and a turn
 * that couldn't finish says so under it with Try again, inside the column at every width.
 */
describe.skipIf(!asked)(
  "a finding's subthread whose turn couldn't finish",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of WINDOWS)
          test(`opens on the finding, then says it couldn't finish with Try again, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window, "failed");
            try {
              await shoot(
                page,
                `finding-subthread-failed-${engine}-${theme}-${window.width}`,
              );
              const drawn = await page.evaluate(() => {
                const box = (element: Element | null) =>
                  element?.getBoundingClientRect() ?? new DOMRect();
                const words = document.querySelector(
                  '[data-slot="finding-words"]',
                );
                const by = document.querySelector('[data-slot="sent-by"]');
                const failed = document.querySelector(
                  '[data-slot="finding-turn-failed"]',
                );
                const again = failed?.querySelector("button") ?? null;
                return {
                  starter: document.querySelector(
                    '[data-slot="subthread-first-view"]',
                  ),
                  found: Boolean(
                    document.querySelector(
                      '[data-slot="finding-context-line"] a',
                    ),
                  ),
                  failedAfterAsk: box(failed).top >= box(by).bottom,
                  gap: Math.round(box(failed).top - box(by).bottom),
                  sameColumn:
                    Math.abs(box(failed).left - box(words).left) <= 1 &&
                    Math.abs(box(failed).right - box(words).right) <= 1,
                  inside:
                    box(failed).left >= 0 &&
                    box(failed).right <= innerWidth &&
                    box(again).right <= innerWidth,
                  again: again?.textContent,
                };
              });
              expect(drawn.starter).toBeNull();
              expect(drawn.found).toBe(true);
              expect(drawn.failedAfterAsk).toBe(true);
              expect(drawn.gap).toBe(24);
              expect(drawn.sameColumn).toBe(true);
              expect(drawn.inside).toBe(true);
              expect(drawn.again).toBe("Try again");
            } finally {
              await page.close();
            }
          }, 90_000);
  },
);

/*
 * FOUND ON STAGING (1.5, E2E 297): the turn named the finding, then the AI provider refused it with a
 * 400, and the subthread said nothing of it: the worker ran the turn, so the browser never heard it
 * fail. Couldn't finish, why, and Try again sit over the box, read from the task itself, in the
 * composer's column at every width, and the alert is never drawn twice.
 */
describe.skipIf(!asked)(
  "a finding's subthread whose named turn the AI provider refused",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of WINDOWS)
          test(`says it couldn't finish, why, and Try again over the box, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window, "refused");
            try {
              await shoot(
                page,
                `finding-subthread-refused-${engine}-${theme}-${window.width}`,
              );
              const drawn = await page.evaluate(() => {
                const box = (element: Element | null) =>
                  element?.getBoundingClientRect() ?? new DOMRect();
                const alerts = document.querySelectorAll(
                  '[data-slot="finding-turn-failed"]',
                );
                const failed = alerts[0] ?? null;
                const answer = document.querySelector(
                  '[data-message-id="answer"]',
                );
                const box2 = document.querySelector(
                  '[data-slot="composer-input"] [role="textbox"]',
                );
                if (!box2) throw new Error("Missing composer input");
                return {
                  count: alerts.length,
                  said: failed?.textContent ?? "",
                  afterAnswer: box(failed).top >= box(answer).bottom,
                  overBox: box(failed).bottom <= box(box2).top,
                  inside:
                    box(failed).left >= 0 && box(failed).right <= innerWidth,
                };
              });
              expect(drawn.count).toBe(1);
              expect(drawn.said).toContain("Couldn't finish");
              expect(drawn.said).toContain(
                "Your AI provider refused the request",
              );
              expect(drawn.said).toContain("Try again");
              expect(drawn.afterAnswer).toBe(true);
              expect(drawn.overBox).toBe(true);
              expect(drawn.inside).toBe(true);
            } finally {
              await page.close();
            }
          }, 90_000);
  },
);

/*
 * FOUND ON STAGING (1.5, E2E 302): with task threads off the item became no task, its turn failed,
 * and the subthread offered only New conversation while the finding said "This is done." The server
 * puts the item back on the lists with why (`workFailure`), and the subthread reads it from there:
 * Couldn't finish, why, and Try again over the box, once, in the composer's column.
 */
describe.skipIf(!asked)(
  "a finding's subthread whose item's own turn couldn't finish",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of WINDOWS)
          test(`says it couldn't finish, why, and Try again over the box, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window, "itemfailed");
            try {
              await shoot(
                page,
                `finding-subthread-itemfailed-${engine}-${theme}-${window.width}`,
              );
              const drawn = await page.evaluate(() => {
                const box = (element: Element | null) =>
                  element?.getBoundingClientRect() ?? new DOMRect();
                const alerts = document.querySelectorAll(
                  '[data-slot="finding-turn-failed"]',
                );
                const failed = alerts[0] ?? null;
                const box2 = document.querySelector(
                  '[data-slot="composer-input"] [role="textbox"]',
                );
                if (!box2) throw new Error("Missing composer input");
                return {
                  count: alerts.length,
                  said: failed?.textContent ?? "",
                  overBox: box(failed).bottom <= box(box2).top,
                  inside:
                    box(failed).left >= 0 && box(failed).right <= innerWidth,
                };
              });
              expect(drawn.count).toBe(1);
              expect(drawn.said).toContain("Couldn't finish");
              expect(drawn.said).toContain(
                "Your AI provider refused the request: prompt is too long.",
              );
              expect(drawn.said).toContain("Try again");
              expect(drawn.overBox).toBe(true);
              expect(drawn.inside).toBe(true);
              await expectSettled(() =>
                page.getByRole("link", { name: "New conversation" }).count(),
              ).toBe(0);
            } finally {
              await page.close();
            }
          }, 90_000);
  },
);
