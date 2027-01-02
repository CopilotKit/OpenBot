import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { style } from "./page-style";
import { test } from "./renderer-crash";

/**
 * THE NEW DESIGN'S MESSAGE TOOLS, IN A REAL BROWSER.
 *
 * A conversation in the new design (bundled from the fixture beside this file, with the app's
 * stylesheet as the app builds it): the Bot's request that opened it, "sent by Ledger"; messages
 * over three days under their day labels; the message box under it all.
 *
 * - Prompts from the Bot and the person use the Bot's finish. Answers sit directly on the page.
 * - Every reply's tools, the newest's too, are hidden until wanted: they come out under the pointer
 *   on a laptop and after a tap on a touch screen, without moving a word: Copy reply, Quote reply,
 *   More reply options, on the reply's line: beside it on a laptop, 27 by 29 with a 15px glyph;
 *   over its top edge at a phone's width (under its foot near the transcript's top), 44px, the
 *   glyph 17px to a finger. A tap on the
 *   person's own message shows its Copy and hides the reply's.
 * - Quote reply puts the reply's first line in the box as a quote.
 * - Read further up while a reply lands, and the jump over the message box is named "New update";
 *   pressed, it goes to the latest message and the keyboard is in the transcript.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/message-tools-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as message-tools-<step>-<engine>-<theme>-<width>.png.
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
  { width: 390, height: 844, tool: [44, 44] },
  // Beside the bubble: 27 wide, the line's 29 tall (the design's `.replyContext`).
  { width: 1440, height: 900, tool: [27, 29] },
];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "message-tools-layout.fixture.tsx")],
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
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: window.width, height: window.height },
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
  await page.goto(`${ORIGIN}/`);
  await page.getByRole("group", { name: "Sent by Ledger" }).waitFor();
  await page.getByRole("button", { name: "Quote reply" }).first().waitFor();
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

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

describe.skipIf(!asked)("the new design's message tools", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS)
        test(`copy, quote and the jump to the latest message, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          const at = `${engine}-${theme}-${window.width}`;
          try {
            await shoot(page, `message-tools-end-${at}`);
            const touch = window.width < 600;

            // The opening brief came from Ledger. The next two prompts came from the person.
            const fills = await page
              .locator("[data-slot=sent-text], [data-slot=bubble-content]")
              .evaluateAll((messages) =>
                messages.map((message) => {
                  const probe = document.createElement("span");
                  probe.style.background = "var(--bot-message)";
                  message.append(probe);
                  const finish = getComputedStyle(probe).backgroundColor;
                  probe.remove();
                  const style = getComputedStyle(message);
                  return {
                    id: message.closest<HTMLElement>("[data-message-id]")
                      ?.dataset.messageId,
                    finish,
                    surface: [
                      style.backgroundColor,
                      style.borderRadius,
                      style.padding,
                    ],
                  };
                }),
              );
            expect(fills.map(({ id }) => id)).toEqual([
              "brief",
              "r1",
              "u2",
              "r2",
              "u3",
              "r3",
            ]);
            for (const { id, finish, surface } of fills) {
              if (id?.startsWith("r")) {
                expect(surface).toEqual(["rgba(0, 0, 0, 0)", "0px", "0px"]);
                continue;
              }
              expect(finish).not.toBe("rgba(0, 0, 0, 0)");
              const brief = id === "brief" && touch;
              expect(surface).toEqual([
                finish,
                brief ? "22px" : "24px",
                brief ? "10px 15px" : touch ? "11px 16px" : "11px 18px",
              ]);
            }
            /*
             * Every reply's tools are hidden until wanted, the newest's too: under the pointer on a
             * laptop, after a tap on a touch screen.
             */
            const shown = (id: string, slot: string) =>
              page.waitForFunction(
                ([id, slot]) =>
                  getComputedStyle(
                    document.querySelector(
                      `[data-message-id="${id}"] ${slot}`,
                    ) as HTMLElement,
                  ).opacity === "1",
                [id, slot],
              );
            const hidden = (id: string, slot: string) =>
              page.waitForFunction(
                ([id, slot]) =>
                  getComputedStyle(
                    document.querySelector(
                      `[data-message-id="${id}"] ${slot}`,
                    ) as HTMLElement,
                  ).opacity === "0",
                [id, slot],
              );
            await page.mouse.move(0, 0);
            await hidden("r3", "[data-reply-actions]");
            await hidden("u3", '[data-slot="own-message-copy"]');

            const firstReply = page.locator('[data-message-id="r1"]');
            await firstReply.scrollIntoViewIfNeeded();
            const words = firstReply.getByText("Here is where the pricing");
            await hidden("r1", "[data-reply-actions]");
            /*
             * Where the words sit in their message and the row after it: a tap may scroll the tools
             * into view, as the design's does, but nothing is pushed about as they come out.
             */
            const placed = () =>
              firstReply.evaluate((reply) => {
                const top = reply.getBoundingClientRect().top;
                const words = [...reply.querySelectorAll("p")].find((p) =>
                  p.textContent?.startsWith("Here is where the pricing"),
                );
                const next = document.querySelector('[data-message-id="u2"]');
                return {
                  words: (words?.getBoundingClientRect().top ?? 0) - top,
                  next: (next?.getBoundingClientRect().top ?? 0) - top,
                };
              });
            const before = await placed();
            if (touch) await words.tap();
            else await firstReply.hover();
            const tools = firstReply.locator("[data-reply-actions]");
            await shown("r1", "[data-reply-actions]");
            // Nothing moved as they came out.
            expect(await placed()).toEqual(before);
            if (touch) {
              // The tap is what showed them, and a tap on the person's message moves them there.
              await page.waitForFunction(() => {
                const reply = document.querySelector('[data-message-id="r1"]');
                return (
                  document.querySelectorAll("[data-tools-open]").length === 1 &&
                  (reply?.matches("[data-tools-open]") ||
                    reply?.querySelector("[data-tools-open]") !== null)
                );
              });
              await shoot(page, `message-tools-tapped-${at}`);
              const mine = page.locator('[data-message-id="u2"]');
              await mine.scrollIntoViewIfNeeded();
              await mine.getByText("Show the yearly price").tap();
              await shown("u2", '[data-slot="own-message-copy"]');
              await hidden("r1", "[data-reply-actions]");
              await shoot(page, `message-tools-tapped-own-${at}`);
              await firstReply.scrollIntoViewIfNeeded();
              await words.tap();
              await shown("r1", "[data-reply-actions]");
              await hidden("u2", '[data-slot="own-message-copy"]');
            }
            const drawn = await tools.evaluate((row) =>
              [...row.querySelectorAll("button")].map((button) => ({
                name: button.getAttribute("aria-label"),
                size: [
                  Math.round(button.getBoundingClientRect().width),
                  Math.round(button.getBoundingClientRect().height),
                ],
                glyph: Math.round(
                  button.querySelector("svg")?.getBoundingClientRect().width ??
                    0,
                ),
                inside:
                  button.getBoundingClientRect().left >= 0 &&
                  button.getBoundingClientRect().right <= innerWidth,
              })),
            );
            expect(drawn.map((tool) => tool.name)).toEqual([
              "Copy reply",
              "Quote reply",
              "More reply options",
            ]);
            // A finger's screen: the design's larger glyph on its 44px tools.
            const finger = await page.evaluate(
              () => matchMedia("(pointer: coarse), (hover: none)").matches,
            );
            for (const tool of drawn) {
              expect(tool.size).toEqual(window.tool);
              expect(tool.glyph).toBe(finger ? 17 : 15);
              expect(tool.inside).toBe(true);
            }
            /*
             * On the reply's line, as the design's conversation has them: beside the words with a
             * mouse, over its top edge in a narrow column or to a finger. Never under the words.
             */
            const line = await firstReply.evaluate((reply) => {
              const bubble = reply
                .querySelector("[data-slot=bubble-content]")
                ?.getBoundingClientRect();
              const row = reply
                .querySelector("[data-reply-actions]")
                ?.getBoundingClientRect();
              // Under its foot instead where its top is too near the transcript's top (`placeTools`).
              const below =
                reply.matches("[data-tools-below]") ||
                reply.querySelector("[data-tools-below]") !== null;
              return bubble && row
                ? {
                    beside: row.left >= bubble.right - 0.5,
                    level: row.top >= bubble.top && row.top < bubble.bottom,
                    over: !below && row.bottom <= bubble.top + 3,
                    under: below && row.top >= bubble.bottom - 3,
                  }
                : null;
            });
            expect(line).toEqual(
              touch
                ? {
                    beside: false,
                    level: false,
                    over: !line?.under,
                    under: !line?.over,
                  }
                : { beside: true, level: true, over: false, under: false },
            );
            await shoot(page, `message-tools-hover-${at}`);

            // Quote reply: the reply's first line in the box, as a quote.
            await tools.getByRole("button", { name: "Quote reply" }).click();
            await page.waitForFunction(() => {
              const written = document.querySelector(
                '[data-slot="composer-input"] [role="textbox"]',
              )?.textContent;
              return (
                written?.startsWith(
                  "> Here is where the pricing page stands.",
                ) && !written.includes("The three plans")
              );
            });
            await shoot(page, `message-tools-quoted-${at}`);

            // Reading further up when a reply lands: the jump says New update.
            const transcript = page.getByRole("region", { name: "Messages" });
            await transcript.hover();
            await page.mouse.wheel(0, -4000);
            await page.waitForFunction(
              () =>
                document
                  .querySelector('[data-slot="message-scroller-viewport"]')
                  ?.getAttribute("data-following") === "false",
            );
            await page.evaluate(() => globalThis.window.land?.());
            const jump = page.getByRole("button", {
              name: "New update. Jump to the latest message",
            });
            await jump.waitFor();
            await page.waitForFunction(
              () =>
                document
                  .querySelector('[data-slot="message-scroller-button"]')
                  ?.getAttribute("data-active") === "true",
            );
            await still(page);
            await shoot(page, `message-tools-new-update-${at}`);

            // The arrow must be on the centre of the disc inside the larger touch target.
            const centre = await jump.evaluate((button) => {
              const target = button.getBoundingClientRect();
              const arrow = button
                .querySelector("svg")
                ?.getBoundingClientRect();
              if (!arrow?.width || !arrow.height)
                throw new Error("No jump arrow");
              return {
                size: [target.width, target.height],
                motion: getComputedStyle(button).transitionProperty,
                dx:
                  arrow.left +
                  arrow.width / 2 -
                  (target.left + target.width / 2),
                dy:
                  arrow.top +
                  arrow.height / 2 -
                  (target.top + target.height / 2),
              };
            });
            expect(centre.size).toEqual([44, 44]);
            expect(centre.motion).toBe("none");
            expect(Math.abs(centre.dx)).toBeLessThanOrEqual(0.5);
            expect(Math.abs(centre.dy)).toBeLessThanOrEqual(0.5);
            // Pressed: at the latest message, the keyboard in the transcript.
            await jump.click();
            await page.waitForFunction(
              () =>
                document.activeElement?.getAttribute("data-slot") ===
                "message-scroller-viewport",
            );
            await page.getByText("One more thing").waitFor();
            await page.waitForFunction(
              () =>
                document
                  .querySelector('[data-slot="message-scroller-viewport"]')
                  ?.getAttribute("data-following") === "true",
            );
          } finally {
            await page.close();
          }
        }, 90_000);
});
