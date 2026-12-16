import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { GROK_BOT_EXPORT_PROMPT } from "@/components/imports/sources/grok-bot";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * The Grok and Grok Bot steps in a real browser, as the import screen shows them above its upload:
 * where to download a Grok export, and the prompt to paste into each Grok Bot with its Copy button.
 * In the app's stylesheet, light and dark, at a laptop's width and a phone's: nothing scrolls
 * sideways, the prompt stays inside the column and scrolls in its own box, and Copy puts the whole
 * prompt on the clipboard.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/import-grok-steps-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as import-grok-<engine>-<theme>-<width>.png.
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
/** https, so the page is a secure context and has a clipboard, as OpenBot's own pages do. */
const ORIGIN = "https://openbot.test";

async function bundle(fixture: string): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, fixture)],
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

const browsers = new Map<string, Browser>();
let script = "";

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("import-grok-steps-layout.fixture.tsx");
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
  theme: "light" | "dark",
  window: { width: number; height: number },
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    ...(engine === "chromium"
      ? { permissions: ["clipboard-read", "clipboard-write"] }
      : {}),
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/steps.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/steps.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .locator('[data-source-steps="grok-bot"]')
    .waitFor({ timeout: 15_000 });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

describe.skipIf(!asked)("the Grok and Grok Bot steps", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`steps, link and prompt in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `import-grok-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
            }
            const sideways = await page.evaluate(
              () => document.documentElement.scrollWidth > innerWidth,
            );
            expect(sideways).toBe(false);

            // Grok: three steps, and the data page opens in a tab of its own.
            const grok = page.locator('[data-source-steps="grok"]');
            await expectSettled(() => grok.locator("ol > li").count()).toBe(3);
            const link = grok.getByRole("link", {
              name: "Open accounts.x.ai/data",
            });
            await expectSettled(() => link.getAttribute("href")).toBe(
              "https://accounts.x.ai/data",
            );
            await expectSettled(() => link.getAttribute("target")).toBe(
              "_blank",
            );

            // Grok Bot: the prompt, whole, scrolling in its own box inside the column.
            const bot = page.locator('[data-source-steps="grok-bot"]');
            await expectSettled(() => bot.locator("ol > li").count()).toBe(3);
            // Named by its caption, as a figure is.
            const figure = bot.getByRole("figure", {
              name: "Prompt for each Bot",
            });
            const prompt = figure.locator("pre[data-prompt-text]");
            await expectSettled(() => prompt.textContent()).toBe(
              GROK_BOT_EXPORT_PROMPT,
            );
            const box = await prompt.evaluate((element) => {
              const rect = element.getBoundingClientRect();
              return {
                left: rect.left,
                right: rect.right,
                height: rect.height,
                scrolls: element.scrollHeight > element.clientHeight,
              };
            });
            expect(box.left).toBeGreaterThanOrEqual(0);
            expect(box.right).toBeLessThanOrEqual(window.width + 0.5);
            expect(box.height).toBeLessThanOrEqual(256 + 1);
            expect(box.scrolls).toBe(true);

            // Copy puts the whole prompt on the clipboard, and says so. Only Chromium lets a test
            // grant the clipboard; WebKit's answer is the browser's, not the button's.
            const copy = bot.getByRole("button", { name: "Copy the prompt" });
            await expectSettled(() => copy.isVisible()).toBe(true);
            if (engine === "chromium") {
              await copy.click();
              await copy.filter({ hasText: "Copied" }).waitFor();
              expect(
                await page.evaluate(() => navigator.clipboard.readText()),
              ).toBe(GROK_BOT_EXPORT_PROMPT);
            }
          } finally {
            await page.close();
          }
        }, 30_000);
});
