import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import {
  bundle,
  ORIGIN,
  PHONE,
  packageDir,
  restyle,
  THEMES,
  type Theme,
  WIDE,
  type Window,
} from "./artifacts-screens.harness";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(30_000);

/**
 * "STOP EVERYTHING" COUNTS ONLY THE JOBS IT STOPS, ON EVERY SURFACE, THE CHAT'S STEP LINE INCLUDED.
 *
 * FOUND ON BUILD 362: the Bot named three jobs, one already finished. The approval card, its rows and
 * the receipt said 2, and the chat's step line for the same call said "Stop 3 jobs · Changing" above
 * them; asked again with nothing running, it said "Stop 3 jobs · Not changed". The line counted the
 * ids the Bot named. Every surface now reads the server's one count (shared/tool-name.ts
 * `stopJobsCount`), and with nothing running the line claims no number.
 *
 * Drawn in a real browser from the app's own components (stop-count-layout.fixture.tsx): the
 * conversation's transcript with the decision dock under it, in light and dark, at a laptop's width
 * and a phone's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/stop-count-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=webkit for WebKit. With OPENBOT_APP_SHOTS=<dir> each page
 * is saved as stop-count-<stage>-<engine>-<theme>-<width>.png.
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

/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2027-01-01T12:00:00Z";

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("stop-count-layout.fixture.tsx");
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      await playwright[engine].launch(
        engine === "chromium" ? { channel: "chromium" } : {},
      ),
    );
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(engine: string, theme: Theme, window: Window, at: string) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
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
  await page.clock.setFixedTime(DRAWN_AT);
  await page.goto(`${ORIGIN}${at}`);
  return page;
}

/** The chat's step line for the call: its card's title, as the person reads it. */
const STEP_TITLE =
  "section[aria-label^='Chat with'] [data-settings-card] figcaption p";

/**
 * The step line's title once it has settled on `expected`, or what it says when it never does: a
 * line that counts the wrong set keeps its wrong number, and the assertion below names it.
 */
async function stepTitle(page: Page, expected: string): Promise<string> {
  const title = page.locator(STEP_TITLE).first();
  await title.waitFor({ timeout: 15_000 });
  await page
    .waitForFunction(
      ([selector, want]) =>
        document.querySelector(selector as string)?.textContent === want,
      [STEP_TITLE, expected],
      { timeout: 5_000 },
    )
    .catch(() => undefined);
  return (await title.innerText()).trim();
}

/** Every number of jobs the page gives, anywhere: "2 jobs", "3 jobs". */
async function countsOn(page: Page): Promise<string[]> {
  const text = await page.locator("body").innerText();
  return [...text.matchAll(/(\d+) jobs?\b/g)].map((match) => match[1] ?? "");
}

const chat = (page: Page) =>
  page.getByRole("region", { name: "Chat with General Assistant" });

describe.skipIf(!asked)("stop everything counts only what it stops", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const size of [WIDE, PHONE]) {
        const named = `${engine}-${theme}-${size.width}`;
        const save = async (page: Page, stage: string) => {
          await restyle(page);
          if (!shots) return;
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `stop-count-${stage}-${named}.png`),
          });
        };

        test(`three named, one finished: the step line, the card and its rows say 2 while it waits, in ${named}`, async () => {
          const page = await open(engine, theme, size, "/channel/conv-waiting");
          try {
            const dock = page.getByRole("region", {
              name: "Pending requests",
            });
            await dock
              .getByRole("heading", {
                name: "Stop 2 jobs in this conversation",
              })
              .waitFor({ timeout: 15_000 });
            await dock
              .locator("[data-stop-job]")
              .nth(1)
              .waitFor({ timeout: 15_000 });
            const title = await stepTitle(page, "Stop 2 jobs");
            await save(page, "waiting");
            expect(title).toBe("Stop 2 jobs");
            expect(await dock.locator("[data-stop-job]").count()).toBe(2);
            expect(await countsOn(page)).not.toContain("3");
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`allowed, then reloaded: the answered line, the card and its rows say 2, in ${named}`, async () => {
          const page = await open(engine, theme, size, "/channel/conv-allowed");
          try {
            const card = chat(page).locator("[data-settings-card]").first();
            await card
              .locator("[data-stop-job]")
              .nth(1)
              .waitFor({ timeout: 15_000 });
            await chat(page)
              .getByText("Stop 2 jobs in this conversation")
              .first()
              .waitFor({ timeout: 15_000 });
            const title = await stepTitle(
              page,
              "Stopped 2 jobs in this conversation. Work they already finished stays done",
            );
            await save(page, "allowed");
            expect(title).toBe(
              "Stopped 2 jobs in this conversation. Work they already finished stays done",
            );
            expect(await card.locator("[data-stop-job]").count()).toBe(2);
            const counts = await countsOn(page);
            expect(counts.length).toBeGreaterThan(0);
            expect(counts.every((count) => count === "2")).toBe(true);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`asked with nothing running: the step line claims no number, in ${named}`, async () => {
          const page = await open(engine, theme, size, "/channel/conv-nothing");
          try {
            const card = chat(page).locator("[data-settings-card]").first();
            await card.getByRole("alert").waitFor({ timeout: 15_000 });
            const title = await stepTitle(page, "Stop jobs");
            await save(page, "nothing");
            expect(await card.getAttribute("data-state")).toBe("refused");
            expect(title).toBe("Stop jobs");
            expect(await countsOn(page)).toEqual([]);
          } finally {
            await page.close();
          }
        }, 90_000);
      }
});
