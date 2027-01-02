import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { answerMessageId } from "@openbot/shared/handoff-markers";
import type { Browser, BrowserType, Page } from "playwright-core";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { style } from "./page-style";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(30_000);

/**
 * WHICH MODEL WROTE A REPLY, IN A REAL BROWSER.
 *
 * FOUND ON STAGING, 2027-01-01: nothing in a chat said which model answered, where Claude.ai and
 * ChatGPT both say it on the reply. A Bot's chat in the new design (reply-model-browser.fixture.tsx),
 * its answers' More reply options asking the server (listConversationReplyModels), answered here as
 * the server answers: two pages, newest first.
 *
 * - An answer whose run is on the second page, found by the person's message it answered when the
 *   thread keeps its words under another id: "Model: Claude Sonnet 4.5".
 * - An answer found by its own last words, after steps: "Model: GPT-5.5".
 * - Another Bot's answer carried home: that Bot's model, "Model: Claude Haiku 4.5".
 * - An answer no run names a model for (a connected Bot that doesn't say): "Model not known".
 * - Report a problem with this response stays under it; where bug reports are off, the menu holds
 *   the model alone.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/reply-model-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir>, each open menu is saved as reply-model-<step>-<engine>-<theme>-<width>.png,
 * and the menu as it was before (no conversation, so no model) as reply-model-before-....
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
const CARRIED = answerMessageId("scout", "run-carried");
const LIST =
  "/api/v2/organizations/default/conversations/conv-ledger/reply-models";

/** The server's two pages of runs, newest first, as listConversationReplyModels gives them. */
const PAGES: Record<string, unknown> = {
  first: {
    replyModels: [
      {
        runId: "run-carried",
        askedMessageId: null,
        lastMessageId: CARRIED,
        model: "anthropic/claude-haiku-4-5",
        name: "Claude Haiku 4.5",
        startedAt: "2026-12-30T11:40:00.000Z",
      },
      {
        runId: "run-2",
        askedMessageId: "u2",
        lastMessageId: "r2",
        model: "openai/gpt-5.5",
        name: "GPT-5.5",
        startedAt: "2026-12-30T11:30:00.000Z",
      },
    ],
    nextCursor: "c2Vjb25k",
  },
  second: {
    replyModels: [
      {
        runId: "run-1",
        askedMessageId: "u1",
        // The thread keeps the words under another id than the app drew them with.
        lastMessageId: "r1-as-stored",
        model: "anthropic/claude-sonnet-4-5",
        name: "Claude Sonnet 4.5",
        startedAt: "2026-12-30T11:00:00.000Z",
      },
    ],
    nextCursor: null,
  },
};

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "reply-model-browser.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [marksPlugin],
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
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
  search = "",
): Promise<{ page: Page; asks: string[] }> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: window.width, height: window.height },
    colorScheme: theme,
    reducedMotion: "reduce",
    hasTouch: window.width < 600,
  });
  await page.clock.setFixedTime(new Date("2026-12-30T12:00:00"));
  page.on("pageerror", (error) => console.error(error));
  const asks: string[] = [];
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, url.pathname.split("/").pop() ?? "");
    if (url.pathname.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (url.pathname === LIST) {
      asks.push(url.search);
      const page = url.searchParams.get("cursor") ? "second" : "first";
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(PAGES[page]),
      });
    }
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}" data-redesign=""><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/${search}`);
  await page.getByText("Nothing is booked.").waitFor();
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  return { page, asks };
}

/** Opens one answer's More reply options, as a mouse or a finger does, and answers its menu. */
async function menuOf(page: Page, id: string, touch: boolean) {
  const reply = page.locator(`[data-message-id="${id}"]`);
  await reply.scrollIntoViewIfNeeded();
  // Both layouts expose tools on the reply. Only the main chat paints a bubble.
  if (touch)
    await reply
      .locator("[data-slot=reply-line] [data-slot=bubble-content]")
      .tap();
  else await reply.hover();
  await reply.getByRole("button", { name: "More reply options" }).click();
  const menu = page.getByRole("menu");
  await menu.waitFor();
  return menu;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

describe.skipIf(!asked)("which model wrote a reply", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS)
        test(`each answer's menu says its model, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const at = `${engine}-${theme}-${window.width}`;
          const touch = window.width < 600;

          // Before: a transcript that is no conversation's says no model, as every menu did.
          const was = await open(engine, theme, window, "?before");
          try {
            const menu = await menuOf(was.page, "r1", touch);
            await menu
              .getByRole("menuitem", {
                name: "Report a problem with this response",
              })
              .waitFor();
            // at once: the menu has drawn its items; a model line would have drawn with them.
            expect(
              await menu.locator('[data-slot="reply-model"]').count(),
            ).toBe(0);
            await shoot(was.page, `reply-model-before-${at}`);
            expect(was.asks).toEqual([]);
          } finally {
            await was.page.close();
          }

          const { page, asks } = await open(engine, theme, window);
          try {
            // Nothing is asked until a menu opens.
            expect(asks).toEqual([]);
            const said = async (id: string) => {
              const menu = await menuOf(page, id, touch);
              const line = menu.locator('[data-slot="reply-model"]');
              await page.waitForFunction(
                () =>
                  document
                    .querySelector('[data-slot="reply-model"]')
                    ?.getAttribute("aria-busy") === null &&
                  (document.querySelector('[data-slot="reply-model"]')
                    ?.textContent ?? "") !== "",
              );
              const words = (await line.textContent()) ?? "";
              return { menu, words };
            };

            // On the second page, found by the person's message it answered.
            const first = await said("r1");
            expect(first.words).toBe("Model: Claude Sonnet 4.5");
            await first.menu
              .getByRole("menuitem", {
                name: "Report a problem with this response",
              })
              .waitFor();
            // Quiet: not something to press.
            // at once: the line has loaded and the menu's items are drawn.
            expect(
              await first.menu.getByRole("menuitem").allTextContents(),
            ).toEqual(["Report a problem with this response"]);
            expect(asks).toEqual(["?limit=50", "?limit=50&cursor=c2Vjb25k"]);
            await shoot(page, `reply-model-open-${at}`);
            await page.keyboard.press("Escape");
            await first.menu.waitFor({ state: "hidden" });

            // By its own last words, after its steps.
            const second = await said("r2");
            expect(second.words).toBe("Model: GPT-5.5");
            await page.keyboard.press("Escape");
            await second.menu.waitFor({ state: "hidden" });

            // Another Bot's answer: that Bot's model.
            const carried = await said(CARRIED);
            expect(carried.words).toBe("Model: Claude Haiku 4.5");
            await page.keyboard.press("Escape");
            await carried.menu.waitFor({ state: "hidden" });

            // No run names a model: said so, never guessed.
            const unknown = await said("r3");
            expect(unknown.words).toBe("Model not known");
            await shoot(page, `reply-model-unknown-${at}`);
          } finally {
            await page.close();
          }

          // In a subthread with reporting off the menu still shows the model alone.
          const quiet = await open(
            engine,
            theme,
            window,
            "?subthread&noreports",
          );
          try {
            const menu = await menuOf(quiet.page, "r2", touch);
            await quiet.page.waitForFunction(
              () =>
                document.querySelector('[data-slot="reply-model"]')
                  ?.textContent === "Model: GPT-5.5",
            );
            // at once: the line has loaded, so the menu is drawn whole.
            expect(await menu.getByRole("menuitem").count()).toBe(0);
          } finally {
            await quiet.page.close();
          }
        }, 120_000);
});
