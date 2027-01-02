import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { style } from "./page-style";
import { test } from "./renderer-crash";
import { screenLinkLooks } from "./screen-link-style";

/**
 * `manage_agents`'s cards hold their layout in a conversation beside the Bot's Setup page, in light
 * and dark, wide and at a phone's width, in Chromium and WebKit: a Bot's agents waiting before and
 * after, then chosen, and refused from a routine; a Bot put back to the default, waiting then done; an
 * agent renamed, shared with everyone waiting, and
 * a member's share refused; an agent's removal waiting, then done; the agents listed and one read.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-tool-cards-agents-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * the page is saved as agents-<engine>-<theme>-<width>.png.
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

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "settings-tool-cards-agents.fixture.tsx"),
    ],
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
  theme: Theme,
  window: { width: number; height: number },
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
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .getByRole("region", { name: "Waiting for your approval" })
    .first()
    .waitFor();
  await page.getByRole("link", { name: "Open Setup" }).first().waitFor();
  await page.locator("[data-agent-id=agent_old]").first().waitFor();
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** What a person would see wrong: sideways scroll, a control cut off, words under a badge, a spill. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const cut = [...document.querySelectorAll("button, a, input")]
      .filter(shown)
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map((control) => control.textContent?.trim() || control.tagName);
    const overlapping: string[] = [];
    for (const row of document.querySelectorAll(
      "[data-side=card] [data-slot=item]",
    )) {
      if (!shown(row)) continue;
      const title = row.querySelector("[data-slot=item-title]");
      const actions = row.querySelector("[data-slot=item-actions]");
      if (!title || !actions) continue;
      const words = title.getBoundingClientRect();
      const badge = actions.getBoundingClientRect();
      if (badge.width === 0) continue;
      const apart =
        words.right <= badge.left + 0.5 ||
        badge.right <= words.left + 0.5 ||
        words.bottom <= badge.top + 0.5 ||
        badge.bottom <= words.top + 0.5;
      if (!apart) overlapping.push(title.textContent?.trim() ?? "");
    }
    const spilling: string[] = [];
    for (const card of document.querySelectorAll(
      "[data-slot=bot-card], [data-slot=decision-card]",
    )) {
      const box = card.getBoundingClientRect();
      for (const child of card.querySelectorAll("*")) {
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
        if (child.matches("input[aria-hidden=true], input[type=checkbox]"))
          continue;
        if (child.parentElement?.closest("svg")) continue;
        if (rect.right > box.right + 0.5 || rect.left < box.left - 0.5)
          spilling.push(
            child.textContent?.trim().slice(0, 40) ?? child.tagName,
          );
      }
    }
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      overlapping,
      spilling: [...new Set(spilling)],
    };
  });
}

describe.skipIf(!asked)(
  "manage_agents' cards beside the Bot's Setup page",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`in ${engine}, ${theme}, ${size.width}px`, async () => {
            const page = await open(engine, theme, { ...size, height: 4800 });
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  fullPage: true,
                  path: join(
                    shots,
                    `agents-${engine}-${theme}-${size.width}.png`,
                  ),
                });
              }
              expect(await measured(page)).toEqual({
                sideways: false,
                cut: [],
                overlapping: [],
                spilling: [],
              });
              // Each approval is titled with what it does, by the agent's or the Bot's name.
              await expectSettled(() =>
                page
                  .getByRole("region", { name: "Waiting for your approval" })
                  .locator(
                    "[data-slot=decision-card] figcaption > div > p:first-child",
                  )
                  .allTextContents(),
              ).toEqual([
                "Change which agents Scout works with",
                "Put Scout back to how it works by default",
                "Share the agent Research desk with everyone's Bots",
                "Remove the agent Old helper",
              ]);
              // The done cards open Setup with the link every settings card uses.
              const links = await screenLinkLooks(page, "[data-slot=bot-card]");
              // Both changing the agents and restoring the default link to this Bot.
              expect(links.map((link) => link.href)).toEqual([
                "/bots/bot_scout/setup",
                "/bots/bot_scout/setup",
              ]);
              for (const link of links)
                expect(link).toMatchObject({
                  underlined: false,
                  chevron: true,
                  primary: true,
                  weight: "500",
                });
            } finally {
              await page.close();
            }
          }, 60_000);
  },
);
