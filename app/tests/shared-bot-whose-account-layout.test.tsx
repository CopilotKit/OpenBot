import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Whose account a shared Bot's apps use, in a real browser: the line on the owner's Sharing page, a
 * colleague's Allow on their own Gmail and what the row reads once it is pressed, and Settings'
 * Shared Bots. Same components as the rest of each screen, so nothing runs off a row or the page at
 * a desktop app's width or a phone's.
 * shared-bot-whose-account.test.tsx holds the behaviour.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/shared-bot-whose-account-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each screen is saved as shared-bot-<step>-<engine>-<theme>-<width>.png,
 * before anything about it is checked.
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
const WIDTHS = [1000, 390];

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "shared-bot-whose-account-layout.fixture.tsx"),
    ],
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

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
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

/** Styled for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => {
    // Every motion to its end at once, as Playwright's `animations: "disabled"` does: one that
    // ends is finished, an endless one (a spinner, a scroll-driven fade) cancelled to its start.
    for (const motion of document.getAnimations()) {
      if (Number.isFinite(Number(motion.effect?.getComputedTiming().endTime)))
        motion.finish();
      else motion.cancel();
    }
  });
}

/** The fixture at `path`, `width` wide. */
async function open(
  engine: string,
  theme: "light" | "dark",
  width: number,
  path: string,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/shared-bot.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // The fixture answers the API itself; anything that reaches the network has nowhere to go.
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/shared-bot.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}?theme=${theme}`);
  return page;
}

async function shoot(page: Page, step: string, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `shared-bot-${step}-${name}.png`),
    fullPage: true,
  });
}

/** Whether everything in `box` sits inside it, and nothing on the page scrolls sideways. */
function fits(box: Locator) {
  return box.evaluate((element) => {
    const outer = element.getBoundingClientRect();
    const inside = [
      ...element.querySelectorAll("p, span, button, a, div"),
    ].every((child) => {
      const inner = child.getBoundingClientRect();
      return (
        inner.width === 0 ||
        (inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5)
      );
    });
    return {
      inside,
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

/** Gmail's row under "Connectors it can use", which Your apps above it has a row for too. */
const gmailRow = (page: Page) =>
  page.locator(
    'section:has(h2:text-is("Connectors it can use")) [data-app="composio-gmail"]',
  );

describe.skipIf(!asked)("whose account a shared Bot's apps use", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const width of WIDTHS) {
        const name = `${engine}-${theme}-${width}`;

        test(`the owner's Sharing page, in ${name}`, async () => {
          const page = await open(engine, theme, width, "/sharing");
          try {
            const audience = page.getByRole("button", { name: /Audience/ });
            await audience.waitFor({ timeout: 15_000 });
            const line = page.locator('[data-slot="own-accounts"]');
            await line.waitFor({ timeout: 15_000 });
            await style(page);
            await shoot(page, "sharing", name);
            expect(await fits(line)).toEqual({ inside: true, sideways: false });
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`a colleague allows their own Gmail from the Bot's page, in ${name}`, async () => {
          const page = await open(engine, theme, width, "/theirs");
          try {
            const row = gmailRow(page);
            await row.waitFor({ timeout: 15_000 });
            await style(page);
            await shoot(page, "theirs", name);
            const allow = row.getByRole("button", {
              name: "Let Finance use your Gmail account",
            });
            await allow.waitFor();
            expect(await fits(row)).toEqual({ inside: true, sideways: false });
            await allow.click();
            await allow.waitFor({ state: "detached", timeout: 15_000 });
            await style(page);
            await shoot(page, "theirs-allowed", name);
            await expectSettled(() => row.getByRole("button").count()).toBe(0);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`Settings' Shared Bots, in ${name}`, async () => {
          const page = await open(engine, theme, width, "/settings");
          try {
            const reset = page.getByRole("button", { name: "Reset" });
            await reset.waitFor({ timeout: 15_000 });
            await style(page);
            await shoot(page, "settings", name);
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
          } finally {
            await page.close();
          }
        }, 90_000);
      }
});
