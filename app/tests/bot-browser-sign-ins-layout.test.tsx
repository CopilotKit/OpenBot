import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * The sites a person signed a Bot's browser in to, on the Bot's Computer page, in a real browser and
 * the app's stylesheet: the list, Sign out with a real mouse, a refused Sign out said on its row, and
 * the empty state. bot-browser-sign-ins.test.tsx holds the behaviour.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-browser-sign-ins-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as bot-browser-sign-ins-<step>-<engine>-<theme>-<width>.png,
 * the page without the section (`before`) included, to compare.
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
const WIDTHS = {
  desktop: { width: 1100, height: 760 },
  phone: { width: 390, height: 844 },
} as const;
const REFUSED = "This Bot's computer isn't answering. Try again in a moment.";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "bot-browser-sign-ins-layout.fixture.tsx"),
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
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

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

async function open(
  engine: string,
  theme: "light" | "dark",
  width: keyof typeof WIDTHS,
  scene: "list" | "empty" | "refused" | "before",
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: WIDTHS[width],
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/bot-browser-sign-ins.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (at.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/bot-browser-sign-ins.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?scene=${scene}&theme=${theme}`);
  return page;
}

async function shoot(page: Page, step: string, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `bot-browser-sign-ins-${step}-${name}.png`),
    fullPage: true,
  });
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > innerWidth);

describe.skipIf(!asked)("The sites a Bot's browser is signed in to", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const width of ["desktop", "phone"] as const) {
        const name = `${engine}-${theme}-${width}`;

        test(`the page before the section, to compare, in ${name}`, async () => {
          const page = await open(engine, theme, width, "before");
          try {
            await page.getByText("Asleep").waitFor({ timeout: 15_000 });
            await style(page);
            await shoot(page, "before", name);
            await expectSettled(() => page.getByText("Signed in").count()).toBe(
              0,
            );
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`the list, and Sign out takes a site off it, in ${name}`, async () => {
          const page = await open(engine, theme, width, "list");
          try {
            const hubspot = page.getByRole("button", {
              name: "Sign out of app-na2.hubspot.com",
            });
            await hubspot.waitFor({ timeout: 15_000 });
            await style(page);
            await shoot(page, "list", name);
            expect(await sideways(page)).toBe(false);
            // Each row's button sits on its row, beside the host, inside the column.
            const rows = page.locator("[data-site]");
            await expectSettled(() => rows.count()).toBe(3);
            for (let index = 0; index < 3; index += 1) {
              const box = await rows.nth(index).boundingBox();
              const button = await rows
                .nth(index)
                .getByRole("button")
                .boundingBox();
              if (!box || !button) throw new Error("row not drawn");
              expect(button.x + button.width).toBeLessThanOrEqual(
                box.x + box.width + 1,
              );
              expect(button.y).toBeGreaterThanOrEqual(box.y - 1);
            }

            // Sign out asks first, and the confirm lays out in the column too.
            await hubspot.click();
            const asked = page.getByRole("dialog");
            await asked.getByRole("button", { name: "Sign out" }).waitFor();
            await style(page);
            await shoot(page, "sign-out-asks", name);
            expect(await sideways(page)).toBe(false);
            await asked.getByRole("button", { name: "Sign out" }).click();
            await page
              .locator('[data-site="https://app-na2.hubspot.com"]')
              .waitFor({ state: "detached" });
            await page.getByText("Signed out of app-na2.hubspot.com").waitFor();
            await style(page);
            await shoot(page, "signed-out", name);
            await expectSettled(() => rows.count()).toBe(2);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`a refused Sign out is said in its confirm, which stays open, in ${name}`, async () => {
          const page = await open(engine, theme, width, "refused");
          try {
            const hubspot = page.getByRole("button", {
              name: "Sign out of app-na2.hubspot.com",
            });
            await hubspot.waitFor({ timeout: 15_000 });
            await style(page);
            await hubspot.click();
            const asked = page.getByRole("dialog");
            await asked.getByRole("button", { name: "Sign out" }).waitFor();
            // Styled for the confirm's classes too, which weren't on the page when it was first styled.
            await style(page);
            await asked.getByRole("button", { name: "Sign out" }).click();
            await asked.getByRole("alert").waitFor();
            await style(page);
            await shoot(page, "refused", name);
            // Said once, in the confirm, and the site is still listed behind it.
            await expectSettled(() => page.getByText(REFUSED).count()).toBe(1);
            await expectSettled(() =>
              page.locator('[data-site="https://app-na2.hubspot.com"]').count(),
            ).toBe(1);
            expect(await sideways(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`no sites yet, in ${name}`, async () => {
          const page = await open(engine, theme, width, "empty");
          try {
            await page.getByText("No sites yet").waitFor({ timeout: 15_000 });
            await style(page);
            await shoot(page, "empty", name);
            expect(await sideways(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 90_000);
      }
});
