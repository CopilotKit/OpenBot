import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { subagentThreadId } from "@openbot/shared/subagent";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * EVERY WAY A SUBTASK CAN END, IN A REAL BROWSER, CLOSED AND OPENED, IN LIGHT AND DARK.
 *
 * Each row says how it ended and its model steps: one OpenBot stopped at its limit names the limit,
 * one that finished says Done, one that failed, was handed back, stopped, cut off or ended any other
 * way says so beside its count, and only the two that never ran (Not started, Blocked) have none.
 * A result that names no model steps (one stored before every ending carried them, or one the
 * runtime answered for a stopped turn) is counted in the subtask's own thread, served here.
 * The conversation is bundled from subtask-partial.fixture.tsx with the app's own stylesheet:
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/subtask-partial-browser.test.ts
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, the engine Safari and OpenBot
 * Desktop on a Mac draw with. With OPENBOT_APP_SHOTS=<dir> each case is saved as
 * subtask-partial-<engine>-<theme>-<width>-<closed|open>.png.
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
/*
 * Served over https, as OpenBot is: a subtask's thread id is derived with `crypto.subtle`, which a
 * browser offers only to a secure page, so over http no row could find its thread to count its steps.
 */
const ORIGIN = "https://openbot.test";

/** The fixture's conversation, and the subtask in it that never started (no thread). */
const PARENT_THREAD = "0193c2a1-5b7e-8f00-9a11-2b3c4d5e6f00";
const NOT_STARTED = "part-7";

/** Each row's status by the start of what it was asked: how it ended and its model steps. */
const STATUSES: Record<string, string> = {
  "Closed-lost deals June": "Stopped at its limit: tool calls · 12 steps",
  "Closed-lost deals September": "Done · 4 steps",
  "Say which quarter": "Answered directly",
  "Read the Fabrikam": "Didn't finish · 7 steps",
  "Email the Contoso": "Handed back · 2 steps",
  "Read the Tailspin": "Stopped · 3 steps",
  "Read the Wingtip": "Not started",
  "Read the Northwind": "Interrupted · 3 steps",
  "Read the Adventure": "Field Desk · Blocked",
  // OpenBot's own rules and limits: not started, never blocked (EBNX14).
  "Loss review deals 18": "Not started: one round per task",
  "Loss review deals 36": "Not started",
  "Read the Litware": "Not started: limit per task",
  "Read the Proseware": "Not started: model not connected",
  // Stored before every ending named its model steps: its thread's three, not its nine calls.
  "Closed-lost deals in May": "Done · 3 steps",
  "Ask Field Desk": "Field Desk · Done · 5 steps",
  // The fused candidate's "Ended" rows: an answer with the card's note as its own field.
  "Closed-lost deals in December": "Stopped at its limit · 6 steps",
  "Summarise the loss": "Ended · 3 steps",
};

/** A subtask's own thread as the store serves it: three model steps, each a call and its answer. */
const THREAD = {
  messages: [
    { id: "t-ask", role: "user", content: "Read the deal." },
    ...[1, 2, 3].flatMap((step) => [
      {
        id: `t-call-${step}`,
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: `t-${step}`,
            type: "function",
            function: { name: "mcp__hubspot__get_deal", arguments: "{}" },
          },
        ],
      },
      {
        id: `t-result-${step}`,
        role: "tool",
        toolCallId: `t-${step}`,
        content: '{"ok":true}',
      },
    ]),
    { id: "t-said", role: "assistant", content: "Read it." },
  ],
};

let notStartedThread = "";
const SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "subtask-partial.fixture.tsx")],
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

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package for ${id}`);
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
let css = "";

async function open(
  browser: Browser,
  theme: "light" | "dark",
  size: { width: number; height: number },
): Promise<Page> {
  const page = await browser.newPage({
    viewport: size,
    reducedMotion: "reduce",
    // Every request is answered here; nothing reaches a server with a certificate to check.
    ignoreHTTPSErrors: true,
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
      });
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    // A subtask's own thread: three model steps, except the one that never started, which has none.
    const read = /^\/api\/copilotkit\/threads\/([^/]+)\/messages$/.exec(path);
    if (read && decodeURIComponent(read[1] ?? "") !== notStartedThread)
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(THREAD),
      });
    return route.fulfill({ status: 404, body: "{}" });
  });
  await page.goto(`${ORIGIN}/?theme=${theme}`);
  await page.locator('[data-message-id="asked"]').first().waitFor();
  await still(page);
  return page;
}

/** The turn's work opened, so each subtask's row shows: every fold that is not a row of its own. */
async function openWork(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const fold of document.querySelectorAll("details:not([open])"))
      if (fold.parentElement?.localName !== "li")
        (fold.querySelector("summary") as HTMLElement | null)?.click();
  });
  await page.getByText("Subtask").first().waitFor();
  await still(page);
}

beforeAll(async () => {
  if (!asked) return;
  notStartedThread = await subagentThreadId(PARENT_THREAD, NOT_STARTED);
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      engine === "webkit"
        ? await playwright.webkit.launch()
        : await playwright.chromium.launch({ channel: "chromium" }),
    );
  const first = browsers.get(engines[0] ?? "chromium");
  if (!first) throw new Error("no browser");
  const page = await open(first, "light", SIZES[0]);
  try {
    await openWork(page);
    // Every row opened, so the stylesheet holds what an opened row draws too.
    for (const summary of await page
      .locator('ol[aria-label="Subtasks"] > li > details > summary')
      .all())
      await summary.click();
    await still(page);
    css = await stylesheet(
      await page.evaluate(() => [
        ...new Set(
          [...document.querySelectorAll("[class]")].flatMap((element) => [
            ...element.classList,
          ]),
        ),
      ]),
    );
  } finally {
    await page.close();
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/**
 * Each subtask row's status, the last part of its line, by the first words of what it was asked
 * (the keys of {@link STATUSES}, passed in: this runs in the page).
 */
function statusesOf(starts: string[]): Record<string, string> {
  const read: Record<string, string> = {};
  for (const summary of document.querySelectorAll("li > details > summary")) {
    const line = summary.lastElementChild;
    const asked = line?.children[2]?.textContent ?? "";
    const start = starts.find((words) => asked.startsWith(words));
    if (start) read[start] = line?.lastElementChild?.textContent?.trim() ?? "";
  }
  return read;
}

describe.if(asked)("every way a subtask can end, in a real browser", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const size of SIZES)
        test(`${engine}, ${theme}, ${size.width}px: each row says how it ended and its model steps, closed and opened`, async () => {
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await open(browser, theme, size);
          try {
            await openWork(page);
            // Rows whose result names no model steps count them once their thread is read.
            // `still` waits for those reads too: the fixture's query client is watched.
            await still(page);
            const starts = Object.keys(STATUSES);
            // Saved before anything is compared, so a miss can be looked at.
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await still(page);
              await page.screenshot({
                path: join(
                  shots,
                  `subtask-partial-${engine}-${theme}-${size.width}-closed.png`,
                ),
                fullPage: true,
              });
            }
            const statuses = await page.evaluate(statusesOf, starts);
            expect(statuses).toEqual(STATUSES);
            // No line runs past the window.
            const widest = await page.evaluate(() =>
              Math.max(
                ...[...document.querySelectorAll("li > details > summary")].map(
                  (summary) => summary.getBoundingClientRect().right,
                ),
              ),
            );
            expect(widest).toBeLessThanOrEqual(size.width);
            const stopped = page
              .locator("li details > summary")
              .filter({ hasText: "Stopped at its limit: tool calls" });
            await stopped.click();
            await page.locator("li details[open]").first().waitFor();
            // And the one OpenBot's one-round rule didn't start (EBNX14): why, in a sentence.
            await page
              .locator("li details > summary")
              .filter({ hasText: "Not started: one round per task" })
              .click();
            await page
              .locator("li details[open]")
              .filter({ hasText: "one round of subtasks per task" })
              .waitFor();
            // Neither it nor any other row OpenBot didn't start is drawn in the block's red.
            expect(
              await page.evaluate(() =>
                [...document.querySelectorAll(".text-destructive")].map(
                  (element) => element.textContent,
                ),
              ),
            ).toEqual(["Blocked"]);
            await still(page);
            if (shots)
              await page.screenshot({
                path: join(
                  shots,
                  `subtask-partial-${engine}-${theme}-${size.width}-open.png`,
                ),
                fullPage: true,
              });
          } finally {
            await page.close();
          }
        }, 60_000);
});
