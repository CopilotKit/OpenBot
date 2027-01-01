import { afterAll, beforeAll, describe } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";

/**
 * THE MESSAGE TOOLS AND DAY LABELS IN A SHARED CONVERSATION, IN A REAL BROWSER.
 *
 * A shared conversation has the transcript every conversation has (message-tools.tsx), so what a
 * Bot's chat offers is here too:
 * - the day over the first line written on it: "Yesterday", then "Today";
 * - under a Bot's finished answer, Copy reply and Quote reply, hidden until the pointer is over it,
 *   or on a touch screen until it is tapped; beside the reader's own message, Copy your message;
 * - Quote reply only where the reader may write: a member Bot Admin lets only read has no box to
 *   quote into, so it isn't offered.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/message-tools-group.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as message-tools-group-<step>-<engine>-<...>.png.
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
const ANSWER = '[data-message-id="i1:courier"]';
const MINE = '[data-message-id="m1"]';

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "message-tools-group.fixture.tsx")],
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

async function open(
  engine: string,
  scene: "member" | "reader",
  theme: "light" | "dark",
  window: { width: number; height: number },
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    hasTouch: window.width < 600,
  });
  // The fixture writes its days off the page's clock, so the page's Date is one stated weekday's
  // midday, never the real one; its timers run as usual.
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
  await page.goto(`${ORIGIN}/scene/${scene}`);
  await page.getByRole("button", { name: "Copy reply" }).waitFor({
    state: "attached",
  });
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

/** Styles every class the page draws. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** Until the row in `line` matching `slot` is drawn at `opacity`. */
function drawnAt(page: Page, line: string, slot: string, opacity: string) {
  return page.waitForFunction(
    ([line, slot, opacity]) => {
      const row = document.querySelector(`${line} ${slot}`);
      return row !== null && getComputedStyle(row).opacity === opacity;
    },
    [line, slot, opacity],
  );
}

describe.skipIf(!asked)("message tools in a shared conversation", () => {
  for (const engine of engines)
    for (const [theme, window] of [
      ["light", { width: 1440, height: 900 }],
      ["dark", { width: 1440, height: 900 }],
      ["light", { width: 390, height: 844 }],
    ] as const)
      test(`day labels, Copy and Quote reply for a member, in ${engine}, ${theme}, ${window.width}px`, async () => {
        const page = await open(engine, "member", theme, window);
        const at = `${engine}-${theme}-${window.width}`;
        try {
          // Each day's first line under its label.
          await page.waitForFunction(() =>
            [...document.querySelectorAll('[role="separator"]')]
              .map((day) => day.getAttribute("aria-label"))
              .join(",")
              .includes("Yesterday,Today"),
          );
          await shoot(page, `message-tools-group-start-${at}`);

          /*
           * The answer's tools are hidden until wanted. (That they come out without moving a word is
           * the same row's test in message-tools-layout.test.tsx.)
           */
          await page.mouse.move(0, 0);
          await drawnAt(page, ANSWER, "[data-reply-actions]", "0");
          const answer = page.locator(ANSWER);
          const words = answer.getByText("Three vendors renew");
          if (window.width < 600) await words.tap();
          else await answer.hover();
          await drawnAt(page, ANSWER, "[data-reply-actions]", "1");
          const tools = answer.locator("[data-reply-actions]");
          await tools.getByRole("button", { name: "Copy reply" }).waitFor();
          await tools.getByRole("button", { name: "Quote reply" }).waitFor();
          await shoot(page, `message-tools-group-answer-${at}`);

          // The reader's own message: Copy your message, under the pointer or after a tap.
          const mine = page.locator(MINE);
          if (window.width < 600)
            await mine.getByText("I'll send the notices").tap();
          else await mine.hover();
          await drawnAt(page, MINE, '[data-slot="own-message-copy"]', "1");
          await mine
            .getByRole("button", { name: "Copy your message" })
            .waitFor();
          await shoot(page, `message-tools-group-mine-${at}`);

          // Quote reply: the answer's first line in the message box.
          if (window.width < 600) await words.tap();
          else await answer.hover();
          await tools.getByRole("button", { name: "Quote reply" }).click();
          await page.waitForFunction(() => {
            const written = document.querySelector(
              '[data-slot="composer-input"] [role="textbox"]',
            )?.textContent;
            return (
              written?.startsWith(
                "> Three vendors renew before the move: the cleaners",
              ) && !written.includes("30 days")
            );
          });
        } finally {
          await page.close();
        }
      }, 90_000);

  for (const engine of engines)
    test(`a member who may only read gets Copy reply and no Quote reply, in ${engine}`, async () => {
      const page = await open(engine, "reader", "light", {
        width: 1440,
        height: 900,
      });
      try {
        const answer = page.locator(ANSWER);
        await answer.hover();
        await drawnAt(page, ANSWER, "[data-reply-actions]", "1");
        await page.waitForFunction((answer) => {
          const names = [
            ...document.querySelectorAll(
              `${answer} [data-reply-actions] button`,
            ),
          ].map((button) => button.getAttribute("aria-label"));
          return names.includes("Copy reply") && !names.includes("Quote reply");
        }, ANSWER);
        // No box to write in at all: the read-only line stands in its place.
        await page.waitForFunction(
          () => document.querySelector('[data-slot="composer-input"]') === null,
        );
        await shoot(page, `message-tools-group-reader-${engine}`);
      } finally {
        await page.close();
      }
    }, 90_000);
});
