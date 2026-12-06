import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { still } from "./page-still";

/**
 * A long conversation in a real browser: it opens at its newest messages, the older ones are read a
 * page at a time as the reader scrolls to the top, and the reader stays on the message they were
 * reading while each page goes in above it. In both themes, at a phone's width and a desktop's, for
 * 1,000 messages and for 10,000.
 *
 * Drawn from the real transcript and the app's stylesheet; the store is played by the fixture, which
 * holds the newest 100 and hands over each older page of 100 after a short wait
 * (long-conversation-browser.fixture.tsx).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/long-conversation-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved there.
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
const WIDTHS = [390, 1440] as const;
const THEMES = ["light", "dark"] as const;
const TOTALS = [1_000, 10_000] as const;
const VIEWPORT = "[data-slot=message-scroller-viewport]";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [
      join(import.meta.dir, "long-conversation-browser.fixture.tsx"),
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
});

async function style(page: Page) {
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({ content: await stylesheet(classes) });
  await page.evaluate(() => document.fonts.ready);
}

async function open(
  engine: string,
  theme: (typeof THEMES)[number],
  width: number,
  query: string,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?${query}`);
  await page.locator("[data-message-id]").first().waitFor({ timeout: 15_000 });
  await style(page);
  return page;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** The first message row in view, and how far below the top of the view it sits. */
function firstInView(page: Page) {
  return page.evaluate((selector) => {
    const view = document.querySelector(selector) as HTMLElement;
    const top = view.getBoundingClientRect().top;
    for (const row of view.querySelectorAll<HTMLElement>("[data-message-id]")) {
      const box = row.getBoundingClientRect();
      if (box.bottom > top + 1)
        return { id: row.dataset.messageId as string, offset: box.top - top };
    }
    throw new Error("no row in view");
  }, VIEWPORT);
}

/** Where a row sits below the top of the view now. */
function offsetOf(page: Page, id: string) {
  return page.evaluate(
    ([selector, wanted]) => {
      const view = document.querySelector(selector as string) as HTMLElement;
      const row = view.querySelector(`[data-message-id="${wanted}"]`);
      if (!row) throw new Error(`row ${wanted} is gone`);
      return row.getBoundingClientRect().top - view.getBoundingClientRect().top;
    },
    [VIEWPORT, id],
  );
}

/**
 * Scroll back to the very top of what is drawn as a person does, with the wheel, until every held
 * row is drawn. A wheel, not `scrollTop`: the transcript stops following the end on the person's
 * own input, as it does in the app.
 */
async function toTheTop(page: Page) {
  const box = await page.locator(VIEWPORT).boundingBox();
  if (!box) throw new Error("no transcript");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let tries = 0; tries < 120; tries += 1) {
    await page.mouse.wheel(0, -2_000);
    await page.waitForTimeout(60);
    const state = await page
      .locator("[data-older-messages]")
      .getAttribute("data-older-messages", { timeout: 100 })
      .catch(() => null);
    if (state === "reading" || state === "failed") return;
  }
  throw new Error("never reached the top of what is held");
}

describe.skipIf(!asked)("a long conversation", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of WIDTHS)
        for (const total of TOTALS)
          test(`opens at its newest message and reads older pages with the reader held in place, in ${engine}, ${theme}, at ${width}px, with ${total.toLocaleString("en")} messages`, async () => {
            const page = await open(engine, theme, width, `total=${total}`);
            const name = `long-${total}-${engine}-${theme}-${width}`;
            try {
              // The newest message is in view; the first is nowhere on the page.
              await page
                .getByText(`Answer ${total - 1}.`, { exact: false })
                .waitFor();
              expect(await page.getByText("Question 0:").count()).toBe(0);
              await shoot(page, `${name}-open`);

              // Scrolled to the top of what is held, the older page is asked for, and said so.
              await toTheTop(page);
              const before = await firstInView(page);
              await page
                .locator('[data-older-messages="reading"]')
                .waitFor({ timeout: 5_000 });
              await shoot(page, `${name}-loading`);
              expect(await page.evaluate(() => window.olderReads)).toBe(1);

              // It goes in above: the reader is still on the same message, where it was.
              await page
                .locator(`[data-message-id="m${total - 101}"]`)
                .waitFor({ state: "attached", timeout: 10_000 });
              await page.waitForTimeout(300);
              const after = await offsetOf(page, before.id);
              expect(Math.abs(after - before.offset)).toBeLessThanOrEqual(4);
              await shoot(page, `${name}-older`);

              // Nothing wider than the page.
              expect(
                await page.evaluate(
                  () =>
                    document.documentElement.scrollWidth >
                    document.documentElement.clientWidth,
                ),
              ).toBe(false);
            } finally {
              await page.close();
            }
          }, 60_000);

  for (const engine of engines)
    for (const theme of THEMES)
      test(`a page that couldn't be read says so with Try again, and Try again reads it, in ${engine}, ${theme}`, async () => {
        const page = await open(
          engine,
          theme,
          390,
          "total=1000&fail=1&delay=200",
        );
        try {
          await toTheTop(page);
          await page.locator('[data-older-messages="failed"]').waitFor();
          await page.getByText("Couldn’t load earlier messages.").waitFor();
          await shoot(page, `long-failed-${engine}-${theme}-390`);
          await page.getByRole("button", { name: "Try again" }).click();
          await page
            .locator('[data-message-id="m899"]')
            .waitFor({ state: "attached", timeout: 10_000 });
          expect(await page.evaluate(() => window.olderReads)).toBe(2);
        } finally {
          await page.close();
        }
      }, 60_000);
});
