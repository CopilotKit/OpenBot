import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { style } from "./page-style";
import { test } from "./renderer-crash";

/**
 * The note above an answer another model gave after a refusal, in a real browser.
 *
 * When the model declines a turn, the server tries it again on the model the provider recommends and
 * says so (`openbot.model-fallback`); the conversation draws OpenBot's note above the answer, as
 * Claude Code shows its notice in the transcript. model-fallback-notice.test.tsx holds the behaviour;
 * this is how it looks, in the app's stylesheet: the app's outlined notice, as wide as the answer's
 * column and starting where it starts, above it, its words whole on a phone, and nothing sideways.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/model-fallback-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as model-fallback-<case>-<engine>-<theme>-<width>.png, before
 * it is checked, so a failing look is there to see. The cases: a turn the model declined, and a run
 * on a model its provider retired (`retired`), moved to the named successor.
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
const ANSWER = /^Here is a short script/;
/** Each switch the fixture can draw (`?case=`), and its note. */
const CASES = {
  declined:
    "Claude Opus 5.5 couldn't answer this, so Claude Opus 4.8 answered instead.",
  // OpenAI shut gpt-5-mini down on 11 Dec 2026; the server moves its runs to the named successor.
  retired:
    "OpenAI retired GPT-5 Mini, so GPT-6.1 Terra answered instead. This conversation stays on GPT-6.1 Terra until you pick another model.",
} as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "model-fallback-layout.fixture.tsx")],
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

async function open(
  engine: string,
  theme: "light" | "dark",
  window: { width: number; height: number },
  kind: keyof typeof CASES,
): Promise<Page> {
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
    if (path === "/conversation.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?theme=${theme}&case=${kind}`);
  await page.getByText(ANSWER).waitFor({ timeout: 15_000 });
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-slot="message-arriving"]')].every(
      (row) => getComputedStyle(row).opacity === "1",
    ),
  );
  return page;
}

describe.skipIf(!asked)("The note above an answer another model gave", () => {
  for (const kind of Object.keys(CASES) as (keyof typeof CASES)[])
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        for (const window of [
          { width: 1000, height: 760 },
          { width: 360, height: 760 },
          { width: 320, height: 640 },
        ])
          test(`${kind}: is the app's notice, above the answer and as wide as its column, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window, kind);
            try {
              const note = page.locator('[data-row="model-fallback"]');
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `model-fallback-${kind}-${engine}-${theme}-${window.width}.png`,
                  ),
                });
              }
              await expectSettled(() => note.count()).toBe(1);
              await expectSettled(() => note.textContent()).toBe(CASES[kind]);
              const drawn = await note.evaluate((element) => {
                const box = element.getBoundingClientRect();
                const look = getComputedStyle(element);
                const answer = [...document.querySelectorAll("p")].find((p) =>
                  p.textContent?.startsWith("Here is a short script"),
                );
                const below = answer?.getBoundingClientRect();
                const words = element.querySelector(
                  '[data-slot="item-description"]',
                );
                return {
                  above: below !== undefined && box.bottom <= below.top,
                  left: below ? Math.abs(box.left - below.left) <= 1 : false,
                  fits: box.left >= 0 && box.right <= innerWidth,
                  sideways: document.documentElement.scrollWidth > innerWidth,
                  outlined: look.borderTopStyle === "solid",
                  wordsWhole: words
                    ? words.scrollHeight <= words.clientHeight + 1
                    : false,
                };
              });
              expect(drawn).toEqual({
                above: true,
                left: true,
                fits: true,
                sideways: false,
                outlined: true,
                wordsWhole: true,
              });
            } finally {
              await page.close();
            }
          }, 90_000);
});
