import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { styler } from "./page-style";
import { test } from "./renderer-crash";

const restyle = styler({ settle: "still" });

/**
 * The Slider as a browser draws it, which happy-dom can't: its focus ring, its keys, and where the
 * `steps` look puts its dots.
 *
 * Base UI focuses the `input` inside a thumb, never the thumb itself, so a ring keyed to the
 * thumb's own `:focus-visible` never showed: a person on the keyboard couldn't see where they were.
 * Here the keyboard reaches each slider with Tab, its thumb shows the ring, the arrows, Home and
 * End move it, and each of the `steps` look's dots sits under the thumb when the thumb is on its
 * stop. In light and dark, at 390 and at 1440.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/slider-look.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as slider-<engine>-<theme>-<width>-<state>.png.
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
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "slider-look.fixture.tsx")],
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

/** The thumb of the slider named `name`, and whether it shows a ring. */
async function thumb(page: Page, name: string) {
  // The ring eases in: read it once it has.
  await still(page);
  return page.evaluate((name) => {
    const input = document.querySelector(`input[aria-label="${name}"]`);
    const thumb = input?.closest("[data-slot=slider-thumb]") as HTMLElement;
    const box = thumb.getBoundingClientRect();
    return {
      // The focus ring is `ring-3`: a shadow spread 3px all round, beside the thumb's own `shadow-xs`.
      ringed: / 0px 0px 0px 3px/.test(getComputedStyle(thumb).boxShadow),
      centre: box.left + box.width / 2,
      value: Number(input?.getAttribute("aria-valuenow")),
      focused: document.activeElement === input,
    };
  }, name);
}

/** Each dot's centre, along the steps slider named `name`. */
async function dots(page: Page, name: string) {
  return page.evaluate((name) => {
    const input = document.querySelector(`input[aria-label="${name}"]`);
    const root = input?.closest("[data-slot=slider]");
    return [...(root?.querySelectorAll("[data-slot=slider-stop]") ?? [])].map(
      (dot) => {
        const box = dot.getBoundingClientRect();
        return box.left + box.width / 2;
      },
    );
  }, name);
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

describe.skipIf(!asked)("the Slider", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS)
        test(`shows where the keyboard is, moves by its keys and puts each dot under its stop, in ${engine}, ${theme}, ${window.width}px`, async () => {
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
              return route.fulfill({
                contentType: "text/javascript",
                body: script,
              });
            const font = join(inter, path.split("/").pop() ?? "");
            if (path.startsWith("/files/") && existsSync(font))
              return route.fulfill({ path: font });
            return route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
            });
          });
          const name = (state: string) =>
            `slider-${engine}-${theme}-${window.width}-${state}`;
          try {
            await page.goto(ORIGIN);
            // Unstyled, a thumb has no size, and Base UI keeps it hidden until it has measured one.
            await page
              .locator("[data-slot=slider-thumb]")
              .first()
              .waitFor({ state: "attached" });
            await restyle(page);
            await page.locator("[data-slot=slider-thumb]").first().waitFor();
            await page.mouse.move(0, 0);
            await still(page);
            await shoot(page, name("rest"));

            // At rest, no ring.
            expect((await thumb(page, "Size, popover")).ringed).toBe(false);

            for (const on of ["panel", "popover"]) {
              // The keyboard reaches the range, and its thumb shows it.
              await page.locator(`input[aria-label="Volume, ${on}"]`).focus();
              await page.keyboard.press("ArrowLeft");
              await page.keyboard.press("ArrowRight");
              const range = await thumb(page, `Volume, ${on}`);
              expect(range.focused).toBe(true);
              expect(range.ringed).toBe(true);
              await page.keyboard.press("End");
              expect((await thumb(page, `Volume, ${on}`)).value).toBe(100);
              await page.keyboard.press("Home");
              expect((await thumb(page, `Volume, ${on}`)).value).toBe(0);

              // And the steps: a ring, its keys, and the thumb on the dot of each stop.
              // Focused, then moved by a key, as Tab would reach it: WebKit's Tab skips a range.
              const size = `Size, ${on}`;
              await page.locator(`input[aria-label="${size}"]`).focus();
              await page.keyboard.press("ArrowRight");
              await page.keyboard.press("ArrowLeft");
              expect(await thumb(page, size)).toMatchObject({
                focused: true,
                ringed: true,
                value: 2,
              });
              const marks = await dots(page, size);
              expect(marks.length).toBe(5);
              await page.keyboard.press("Home");
              for (let stop = 0; stop < marks.length; stop += 1) {
                await still(page);
                const now = await thumb(page, size);
                expect(now.value).toBe(stop);
                expect(Math.abs(now.centre - (marks[stop] ?? 0))).toBeLessThan(
                  1,
                );
                await page.keyboard.press("ArrowRight");
              }
              // Past the last stop it stays there.
              expect((await thumb(page, size)).value).toBe(4);
              await page.keyboard.press("Home");
              await page.keyboard.press("End");
              expect((await thumb(page, size)).value).toBe(4);
              await page.keyboard.press("ArrowLeft");
              await page.keyboard.press("ArrowLeft");
            }
            await still(page);
            await shoot(page, name("focused"));

            // A disabled slider can't be reached, and doesn't move.
            const off = page.locator('input[aria-label="Off steps, popover"]');
            await expectSettled(() => off.isDisabled()).toBe(true);
            await off.focus();
            await page.keyboard.press("ArrowRight");
            expect((await thumb(page, "Off steps, popover")).value).toBe(1);

            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
          } finally {
            await page.close();
          }
        }, 60_000);
});
