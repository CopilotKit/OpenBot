import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  ASKED_IN,
  HELPER_ANSWER,
  HELPER_BOT,
  HELPER_TASK,
  helperTask,
} from "./helper-thread-sent-from.data";
import { style } from "./page-style";
import { setDefaultTimeout, test } from "./renderer-crash";

// It launches a browser: at least Playwright's 30 s (scripts/test-timeouts.test.ts).
setDefaultTimeout(30_000);

/**
 * A HELPER'S THREAD NAMES THE BOT THAT SENT IT, NEVER ITS AGENT AS THE ONE IT WENT TO.
 *
 * Found on staging (2 Jan 2027): a helper's thread opened with "sent by General Assistant to
 * OpenBot". A helper is work a Bot hands out of the person's conversation with it to a conversation
 * of its own with the same Bot (the server's `delegate`), so the Bot that sent it is the Bot doing
 * it. The task's `agent` is which of that Bot's agents runs it, often its built-in one, named
 * OpenBot; naming it after "to" read as if another Bot had been sent the work. The line now says
 * which Bot sent the work and leads back to the conversation that asked, and nothing else.
 *
 * Drawn in a real browser from the real transcript and the app's stylesheet, with the task read from
 * the API as the server serves a helper, its `agent` included.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/helper-thread-sent-from.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each page is saved as helper-thread-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = asked
  ? [...selectedEngines(process.env.OPENBOT_APP_ENGINES)]
  : ["chromium"];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";
const WIDTHS = [390, 1440] as const;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

const BOT = {
  ...getGetBotResponseMock().bot,
  id: HELPER_BOT.id,
  name: HELPER_BOT.name,
};

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "helper-thread-sent-from.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // `@/lib/marks` is Vite's `import.meta.glob`, so no brand marks, as in the other browser tests.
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

async function open(engine: string, theme: Theme, width: number) {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 800 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const get = route.request().method() === "GET";
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (get && path === `${ORGANIZATION}/tasks/${HELPER_TASK}`)
      return route.fulfill({ json: { task: helperTask } });
    if (get && path === `${ORGANIZATION}/bots`)
      return route.fulfill({ json: { bots: [BOT], nextCursor: null } });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.getByText(HELPER_ANSWER).waitFor({ timeout: 15_000 });
  // The task and its Bot are read: the line leads back, under the Bot's name.
  await page
    .getByRole("link", { name: `Sent from ${HELPER_BOT.name}` })
    .waitFor({ timeout: 15_000 });
  // The app's own stylesheet, then the fonts and a page that has stopped moving.
  await style(page, { settle: "still" });
  return page;
}

describe.skipIf(!asked)("a helper's thread", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const width of WIDTHS)
        test(`opens with the Bot that sent it and leads back, never naming its agent, in ${engine}, ${theme}, at ${width}px`, async () => {
          const page = await open(engine, theme, width);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `helper-thread-${engine}-${theme}-${width}.png`,
                ),
              });
            }
            const drawn = await page.evaluate(() => {
              const origin = document.querySelector(
                '[data-slot="turn-origin"][data-kind="task"]',
              );
              const label = origin?.firstElementChild ?? null;
              const back = label?.querySelector("a") ?? null;
              const box = label?.getBoundingClientRect();
              return {
                // The words are what's under test: who the line says sent the work.
                line: label?.textContent?.trim(),
                back: back?.getAttribute("href"),
                agentNamed: Boolean(
                  document.querySelector('[data-slot="task-agent"]'),
                ),
                inside: box
                  ? box.left >= -0.5 && box.right <= innerWidth + 0.5
                  : false,
              };
            });
            expect(drawn).toEqual({
              line: `Sent from ${HELPER_BOT.name}`,
              back: `/channel/${ASKED_IN}`,
              agentNamed: false,
              inside: true,
            });
          } finally {
            await page.close();
          }
        }, 120_000);
});
