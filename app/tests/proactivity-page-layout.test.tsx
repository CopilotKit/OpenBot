import { beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { ownBrowsersAsked } from "./browser-engines";
import { test } from "./renderer-crash";

/**
 * A Bot's Proactivity page holds its layout from a phone to the widest page column, light and dark:
 * each thing the Bot raised keeps Work on it, Useful, Not useful and Hide whole inside its row, the
 * Not useful popover stays on screen, and the paused notice's Turn back on shows whole.
 *
 * Rendered in real browsers, one at a time, with the app's stylesheet and the real components.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/proactivity-page-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the page at each width, light and dark, with the Not
 * useful popover open, as proactivity-<browser>-<width>-<theme>.png.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDTHS = { phone: 390, wide: 768 } as const;

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "proactivity-page-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

let script: string;
let css: string | undefined;
const engines: { name: string; type: BrowserType; channel?: string }[] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  engines.push(
    { name: "chromium", type: playwright.chromium, channel: "chromium" },
    { name: "webkit", type: playwright.webkit },
  );
});

/** Each engine in turn, one browser open at a time, always closed. */
async function eachBrowser(
  use: (name: string, browser: Browser) => Promise<void>,
) {
  for (const { name, type, channel } of engines) {
    let browser: Browser;
    try {
      browser = await type.launch(channel ? { channel } : {});
    } catch (error) {
      // WebKit is looked at where it is installed; Chromium is required.
      if (name === "chromium") throw error;
      console.warn(`${name} not installed, skipped: ${String(error)}`);
      continue;
    }
    try {
      await use(name, browser);
    } finally {
      await browser.close();
    }
  }
}

async function open(
  browser: Browser,
  width: number,
  theme: "light" | "dark" = "light",
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/page.js"></script></body></html>`,
      });
    if (path === "/page.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?width=${width}`);
  try {
    await page.getByText("Proactivity is paused").waitFor({ timeout: 10_000 });
  } catch (error) {
    // Say what the page drew instead, so a failure here is read without opening a browser.
    const drawn = await page.evaluate(() => document.body.innerText);
    throw new Error(`The page never drew its notice. It drew:\n${drawn}`, {
      cause: error,
    });
  }
  await page.getByText("Acme's renewal quote expires Friday").waitFor();
  await page.getByRole("textbox", { name: "What it has learned" }).waitFor();
  if (!css) {
    // The popover's classes too, so its look is in the stylesheet before it opens.
    await page.getByRole("button", { name: "Not useful" }).first().click();
    await page.getByText("Why wasn't it useful?").waitFor();
    const classes = await page.evaluate(() => [
      ...new Set(
        [...document.querySelectorAll("[class]")].flatMap((element) => [
          ...element.classList,
        ]),
      ),
    ]);
    css = await stylesheet([
      ...classes,
      "bg-background",
      "text-foreground",
      "dark",
    ]);
    await page.keyboard.press("Escape");
  }
  await page.addStyleTag({ content: css });
  await page.evaluate(() => document.fonts.ready);
  return page;
}

type Box = { left: number; right: number; top: number; bottom: number };

/** Each raised item's row, and its buttons, as the browser drew them. */
async function rows(page: Page) {
  return page.evaluate(() => {
    const box = (element: Element): Box => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      };
    };
    return [...document.querySelectorAll("[data-slot=page-rows] > div")]
      .filter((row) => row.querySelector("button[aria-label='Useful']"))
      .map((row) => ({
        row: box(row),
        buttons: [...row.querySelectorAll("button")].map((button) => ({
          name: button.getAttribute("aria-label") ?? button.textContent ?? "",
          ...box(button),
        })),
      }));
  });
}

describe.skipIf(!asked)("a Bot's Proactivity page", () => {
  for (const [label, width] of Object.entries(WIDTHS)) {
    test(`at ${label} width (${width}px), every item's buttons, the popover and Turn back on show whole`, async () => {
      await eachBrowser(async (name, browser) => {
        const page = await open(browser, width);
        try {
          const drawn = await rows(page);
          expect(drawn).toHaveLength(2);
          for (const { row, buttons } of drawn) {
            expect(buttons.map((button) => button.name)).toEqual(
              expect.arrayContaining(["Work on it", "Useful", "Not useful"]),
            );
            for (const button of buttons)
              expect({
                browser: name,
                button: button.name,
                inside:
                  button.left >= row.left - 0.5 &&
                  button.right <= row.right + 0.5,
              }).toEqual({ browser: name, button: button.name, inside: true });
          }

          const turnBackOn = await page
            .getByRole("button", { name: "Turn back on" })
            .boundingBox();
          expect(
            turnBackOn !== null && turnBackOn.x + turnBackOn.width <= width,
          ).toBe(true);

          await page
            .getByRole("button", { name: "Not useful" })
            .first()
            .click();
          const popover = await page
            .locator("[data-slot=popover-content]")
            .boundingBox();
          expect({
            browser: name,
            onScreen:
              popover !== null &&
              popover.x >= 0 &&
              popover.x + popover.width <= width,
          }).toEqual({ browser: name, onScreen: true });
        } finally {
          await page.close();
        }
      });
    }, 120_000);
  }

  test.skipIf(!shots)(
    "screenshots at each width, light and dark",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await eachBrowser(async (name, browser) => {
        for (const [label, width] of Object.entries(WIDTHS))
          for (const theme of ["light", "dark"] as const) {
            const page = await open(browser, width, theme);
            try {
              await page.screenshot({
                path: join(shots, `proactivity-${name}-${label}-${theme}.png`),
                fullPage: true,
              });
              await page
                .getByRole("button", { name: "Not useful" })
                .first()
                .click();
              await page.getByText("Why wasn't it useful?").waitFor();
              await page.getByRole("button", { name: "Too small" }).click();
              // Off the chip, and past the buttons' color transitions, so it shows as picked.
              await page.mouse.move(0, 0);
              await page.waitForFunction(
                () => document.getAnimations().length === 0,
              );
              await page.screenshot({
                path: join(
                  shots,
                  `proactivity-${name}-${label}-${theme}-not-useful.png`,
                ),
              });
            } finally {
              await page.close();
            }
          }
      });
    },
    300_000,
  );
});
