import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { drawnBox, styler } from "./page-style";
import { test } from "./renderer-crash";

const style = styler({ settle: "still" });

/**
 * Support access in a real browser, light and dark, at a desktop app's width and a phone's, in the
 * app's real Admin frame (admin-support-access-layout.fixture.tsx): Admin, Support access off and on
 * with its history; the support session's bar over a normal Admin screen; the page a support session
 * ends on; and `manage_support_access`'s cards in a conversation. Managed updates, the neighbouring
 * Admin page, is drawn the same way to compare against.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/admin-support-access-layout.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each page is saved as support-<page>-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = [...selectedEngines(process.env.OPENBOT_APP_ENGINES)];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDTHS = [1280, 390];
/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "admin-support-access-layout.fixture.tsx"),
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

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function openIn(
  engine: string,
  width: number,
  theme: "light" | "dark",
  at: string,
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  await page.clock.setFixedTime(DRAWN_AT);
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/support.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/support.js"></script></body></html>`,
    });
  });
  const join_ = at.includes("?") ? "&" : "?";
  await page.goto(`${ORIGIN}${at}${join_}theme=${theme}`);
  return page;
}

async function shoot(page: Page, name: string) {
  await style(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `support-${name}.png`),
    fullPage: true,
  });
}

/** Whether everything in `box` sits inside it, and nothing on the page scrolls sideways. */
function fits(box: Locator) {
  return box.evaluate((element) => {
    const outer = element.getBoundingClientRect();
    const inside = [
      ...element.querySelectorAll("p, button, a, input, li"),
    ].every((child) => {
      const inner = child.getBoundingClientRect();
      // A control's own hidden input (a radio's) is drawn 1px and out of the way, as Base UI hides it.
      return (
        inner.width <= 1 ||
        (inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5)
      );
    });
    return {
      inside,
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

describe.skipIf(!asked)("support access in a browser", () => {
  for (const engine of engines)
    for (const width of WIDTHS)
      for (const theme of ["light", "dark"] as const) {
        const name = `${engine}-${theme}-${width}`;
        const open = (at: string) => openIn(engine, width, theme, at);
        const check = async (
          at: string,
          ready: (page: Page) => Promise<unknown>,
          shot: string,
          box = "main",
        ) => {
          const page = await open(at);
          try {
            await ready(page);
            await shoot(page, `${shot}-${name}`);
            expect(await fits(page.locator(box).first())).toEqual({
              inside: true,
              sideways: false,
            });
          } finally {
            await page.close();
          }
        };

        test(
          `Support access off, with its history, in ${name}`,
          () =>
            check(
              "/admin/support-access?access=off",
              (page) =>
                page
                  .locator("[data-support-grant]")
                  .first()
                  .waitFor({ timeout: 15_000 }),
              "off",
            ),
          90_000,
        );

        test(
          `Support access on, with support in now, in ${name}`,
          () =>
            check(
              "/admin/support-access?access=on",
              (page) =>
                page
                  .locator("[data-support-entry]")
                  .first()
                  .waitFor({ timeout: 15_000 }),
              "on",
            ),
          90_000,
        );

        test(
          `the support session's bar over an Admin screen, in ${name}`,
          () =>
            check(
              "/admin/management?session=1",
              async (page) => {
                await page
                  .getByRole("complementary", { name: "Support session" })
                  .waitFor({ timeout: 15_000 });
                await page.getByText("Install ID").waitFor({ timeout: 15_000 });
                // The frame draws it in its own column, so the bar over every page stands down.
                await expectSettled(() =>
                  page
                    .getByRole("complementary", { name: "Support session" })
                    .count(),
                ).toBe(1);
              },
              "banner",
              "[data-support-session]",
            ),
          90_000,
        );

        test(
          `the support session's bar over a page drawn without a frame, in ${name}`,
          () =>
            check(
              "/refused?session=1",
              async (page) => {
                const bar = page.getByRole("complementary", {
                  name: "Support session",
                });
                await bar.waitFor({ timeout: 15_000 });
                await page.getByRole("alert").waitFor({ timeout: 15_000 });
                await expectSettled(() => bar.count()).toBe(1);
                // Above the page, not over it, with Exit on it.
                const top = await drawnBox(bar);
                const said = await drawnBox(page.getByRole("alert"));
                expect((top?.y ?? 0) + (top?.height ?? 0)).toBeLessThanOrEqual(
                  said?.y ?? 0,
                );
                await expectSettled(() =>
                  bar.getByRole("button", { name: "Exit" }).count(),
                ).toBe(1);
              },
              "outside-frame",
              "[data-support-session]",
            ),
          90_000,
        );

        test(
          `the support session ended page, in ${name}`,
          () =>
            check(
              "/support-ended",
              (page) => page.getByRole("heading").waitFor({ timeout: 15_000 }),
              "ended",
            ),
          90_000,
        );

        for (const scene of ["support-read", "support-on", "support-off"])
          test(
            `${scene} cards in a conversation, in ${name}`,
            () =>
              check(
                `/conversation/${scene}`,
                (page) =>
                  page
                    .locator("[data-settings-card][data-state=done]")
                    .first()
                    .waitFor({ timeout: 15_000 }),
                `cards-${scene}`,
                "[data-settings-card][data-state=done]",
              ),
            90_000,
          );

        test(
          `Managed updates, the neighbouring page, in ${name}`,
          () =>
            check(
              "/admin/management",
              (page) =>
                page.getByText("Install ID").waitFor({ timeout: 15_000 }),
              "neighbour-management",
            ),
          90_000,
        );
      }
});
