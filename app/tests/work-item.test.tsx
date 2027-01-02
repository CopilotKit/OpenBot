import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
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
import { test } from "./renderer-crash";
import {
  apiRequest,
  apiSubthread,
  apiTask,
  BOT,
  QUESTION,
  SUBTHREAD,
  TASK,
  TITLE,
} from "./work-item.data";

/**
 * A Bot's work that waits on the person, in its main chat, in the new design: the question it
 * waits on draws once, in the decision dock above the message box, and the work item in the chat
 * has the design's Manage menu (`.manageTask` and `.popDesk`).
 *
 * FOUND ON STAGING (the 1.5 walk, 31 Dec 2026): the same question drew twice, in the dock and
 * again in the chat as "Needs your input · Waiting for your answer: …", and the work item had no
 * menu at all.
 *
 * Drawn in a real browser from the app's own components (work-item.fixture.tsx), with the server
 * answering the open question, the task and its subthread.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/work-item.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=webkit for WebKit. With OPENBOT_APP_SHOTS=<dir> each
 * screen is saved as work-item-<rest|menu>-<engine>-<theme>-<width>.png.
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

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("work-item.fixture.tsx");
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

const API = "/api/v2/organizations/default";

async function open(
  engine: string,
  theme: Theme,
  window: Window,
  /** The work runs and asks nothing, where the server takes a Redirect. */
  redirect = false,
) {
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
    const get = route.request().method() === "GET";
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (get && path === `${API}/people/me/requests`)
      return route.fulfill({
        json: {
          requests: redirect ? [] : [apiRequest()],
          counts: { open: redirect ? 0 : 1, later: 0 },
          nextCursor: null,
        },
      });
    if (get && path === `${API}/tasks/${TASK}`)
      return route.fulfill({
        json: { task: apiTask(redirect ? "working" : "needs_input") },
      });
    if (get && path === `${API}/conversations/${SUBTHREAD}`)
      return route.fulfill({ json: { conversation: apiSubthread() } });
    if (get && path === `${API}/bots`)
      return route.fulfill({
        json: { bots: [{ id: BOT, name: "Ledger" }], nextCursor: null },
      });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/${redirect ? "?redirect" : ""}`);
  // The dock asks the question, and the work item has read its task.
  if (!redirect)
    await page
      .getByRole("heading", { name: QUESTION })
      .waitFor({ timeout: 15_000 });
  await page
    .getByRole("button", { name: `Manage ${TITLE}` })
    .waitFor({ timeout: 15_000 });
  await restyle(page);
  return page;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** What a person would see wrong anywhere: sideways scroll, or a control cut off at the edge. */
async function broken(page: Page) {
  return page.evaluate(() => ({
    sideways: document.documentElement.scrollWidth > innerWidth,
    cut: [...document.querySelectorAll("button, a, [role=menuitem]")]
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return (
          rect.width > 0 && (rect.left < -0.5 || rect.right > innerWidth + 0.5)
        );
      })
      .map((control) => control.textContent?.trim() || control.tagName),
  }));
}

describe.skipIf(!asked)(
  "work that waits on the person, in its main chat",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`in ${engine}, ${theme}, ${size.width}px`, async () => {
            const phone = size.width === PHONE.width;
            const name = `${engine}-${theme}-${size.width}`;
            const page = await open(engine, theme, size);
            try {
              await shoot(page, `work-item-rest-${name}`);
              expect(await broken(page)).toEqual({ sideways: false, cut: [] });

              // The question draws once on the whole page: in the dock, never again in the chat.
              // Each place it is written, by the nearest part that draws it, so a second names itself.
              const said = () =>
                page.evaluate(
                  (words) =>
                    [...document.querySelectorAll("body *")]
                      .filter(
                        (element) =>
                          [...element.childNodes].some(
                            (node) =>
                              node.nodeType === Node.TEXT_NODE &&
                              node.textContent?.includes(words),
                          ) &&
                          element.getClientRects().length > 0 &&
                          // The dock's spoken announcement is heard, not drawn.
                          !element.closest(".sr-only, [role=status]"),
                      )
                      .map(
                        (element) =>
                          element
                            .closest("[data-slot]")
                            ?.getAttribute("data-slot") ?? element.tagName,
                      ),
                  QUESTION.slice(0, 24),
                );
              await expectSettled(said).toEqual(["request-dock"]);
              await expectSettled(() =>
                page
                  .locator('[data-slot="task-report"][data-kind="needs"]')
                  .count(),
              ).toBe(0);

              // The work item's Manage button: the design's square, 32px, 44px where a finger taps.
              const manage = page.getByRole("button", {
                name: `Manage ${TITLE}`,
              });
              const box = await manage.boundingBox();
              expect(box && Math.round(box.width)).toBe(phone ? 44 : 32);
              expect(box && Math.round(box.height)).toBe(phone ? 44 : 32);

              // Its menu: the design's rows, in its order, on the screen.
              await manage.click();
              const menu = page.getByRole("menu", { name: TITLE });
              await menu
                .getByRole("menuitem", { name: "Take over" })
                .waitFor({ timeout: 15_000 });
              await restyle(page);
              await shoot(page, `work-item-menu-${name}`);
              await expectSettled(async () =>
                (await menu.getByRole("menuitem").allTextContents()).map(
                  (text) => text.trim(),
                ),
              ).toEqual([
                "Review request",
                "Write a reply",
                "Later",
                "Take over",
                "Open subthread",
                "Stop",
              ]);
              const drawn = await menu.boundingBox();
              expect(drawn).not.toBeNull();
              if (drawn) {
                // The design's `.popDesk`: min(244px, 94vw) wide, all of it on the screen.
                expect(Math.round(drawn.width)).toBeLessThanOrEqual(244);
                expect(drawn.x).toBeGreaterThanOrEqual(0);
                expect(drawn.x + drawn.width).toBeLessThanOrEqual(size.width);
                expect(drawn.y + drawn.height).toBeLessThanOrEqual(size.height);
              }
              expect(await broken(page)).toEqual({ sideways: false, cut: [] });
            } finally {
              await page.close();
            }
          }, 120_000);
  },
);

describe.skipIf(!asked)("Redirect on work that runs and asks nothing", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const size of [WIDE, PHONE])
        test(`in ${engine}, ${theme}, ${size.width}px`, async () => {
          const name = `${engine}-${theme}-${size.width}`;
          const page = await open(engine, theme, size, true);
          try {
            // Redirect where Write a reply would be: the work asks nothing.
            await page.getByRole("button", { name: `Manage ${TITLE}` }).click();
            const menu = page.getByRole("menu", { name: TITLE });
            await menu
              .getByRole("menuitem", { name: "Redirect" })
              .waitFor({ timeout: 15_000 });
            await restyle(page);
            await shoot(page, `work-item-redirect-menu-${name}`);
            await expectSettled(async () =>
              (await menu.getByRole("menuitem").allTextContents()).map((text) =>
                text.trim(),
              ),
            ).toEqual(["Redirect", "Take over", "Open subthread", "Stop"]);
            expect(await broken(page)).toEqual({ sideways: false, cut: [] });

            // The box turns to the work: the band says which, in the dock's place, as wide as the box.
            await menu.getByRole("menuitem", { name: "Redirect" }).click();
            const band = page.getByRole("region", {
              name: `Redirecting ${TITLE}`,
            });
            await band.waitFor({ timeout: 15_000 });
            await restyle(page);
            await shoot(page, `work-item-redirect-band-${name}`);
            const drawn = await band.boundingBox();
            const box = await page
              .locator('[data-slot="composer-stand-in"]')
              .boundingBox();
            expect(
              drawn && box && Math.abs(drawn.width - box.width),
            ).toBeLessThanOrEqual(32);
            expect(await broken(page)).toEqual({ sideways: false, cut: [] });

            // Close turns it back.
            await page
              .getByRole("button", { name: "Close and keep draft" })
              .click();
            await expectSettled(() => band.count()).toBe(0);
          } finally {
            await page.close();
          }
        }, 120_000);
});
