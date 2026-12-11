import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { formatDate } from "@openbot/shared/time-text";
import type { Browser, Page } from "playwright-core";
import {
  bundle,
  NARROW,
  packageDir,
  stylesheet,
  THEMES,
  type Theme,
  WIDE,
  type Window,
} from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

/**
 * Memory says a memory brought over from another assistant was imported, never that a Bot formed
 * it, whether it is the person's or one Bot's own.
 *
 * FOUND IN THE IMPORTS END-TO-END WALK: the memories of a Claude project, kept as the memory of the
 * Bot made for that project, read "From Claude · Formed by Garden planner". The Bot learned none of
 * them: the person brought them. ChatGPT marks only what it saved itself as "Memory updated", and
 * Claude and Gemini keep what an import brought as entries of its own; none says the assistant
 * learned what was imported. Such a memory now reads "Imported from Claude", as an imported memory
 * that is the person's does, and names the Bot it belongs to, the only one that uses it. A memory a
 * Bot did form still says so.
 *
 * Drawn in a real browser from memory-show-more.fixture.tsx, the real Memory page, the server
 * answered at the API's addresses.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/memory-imported-origin-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each screen is saved as
 * memory-imported-origin-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";
const MEMORIES = `${ORGANIZATION}/people/me/memories`;
const SOURCES = `${ORGANIZATION}/people/me/memory-sources`;
const BOTS = `${ORGANIZATION}/bots`;

// This year's, so the day reads without one, as the page says it to a person in UTC.
const AT = new Date().toISOString();
const DAY = formatDate(
  AT,
  { month: "short", day: "numeric", timeZone: "UTC" },
  "en-US",
);
const memory = (fields: Record<string, unknown>) => ({
  sourceId: null,
  enabled: true,
  reviewState: "confirmed",
  sourceLink: null,
  observedAt: AT,
  createdAt: AT,
  updatedAt: AT,
  ...fields,
});

/** What the backend's import writes (imports/apply-memories.ts), and one a Bot formed itself. */
const LISTED = [
  // A Claude project's memory, kept as the memory of the Bot made for the project.
  memory({
    id: "claude-project",
    content: "Grows tomatoes in raised beds on the south fence.",
    provenance: "Imported from Claude",
    formedBy: "bot",
    formedByBotId: "garden",
    sourceApp: "Claude",
  }),
  // A Grok Bot's own, kept as the memory of the Bot it came over as.
  memory({
    id: "grok-bot",
    content: "Waters the garden before 8am in summer.",
    provenance: "Imported from Grok",
    formedBy: "bot",
    formedByBotId: "garden",
    sourceApp: "Grok",
  }),
  // A memory about the person, from the memory prompt pasted into ChatGPT.
  memory({
    id: "chatgpt",
    content: "Lives in Portland, Oregon.",
    provenance: "Imported from ChatGPT",
    formedBy: "import",
    formedByBotId: null,
    sourceApp: "ChatGPT",
  }),
  // One the Bot did form, from a record it read.
  memory({
    id: "formed",
    content: "Orders seeds from Territorial Seed Company every January.",
    provenance: `Gmail, observed ${AT}`,
    reviewState: "unreviewed",
    formedBy: "bot",
    formedByBotId: "garden",
    sourceApp: "Gmail",
  }),
];

const browsers: [string, Browser][] = [];
let script: string;
let css: string | undefined;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("memory-show-more.fixture.tsx");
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

async function open(
  browser: Browser,
  theme: Theme,
  window: Window,
): Promise<Page> {
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "UTC",
  });
  page.on("pageerror", (error) => console.error(error));
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, url.pathname.split("/").pop() ?? "");
    if (url.pathname.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (url.pathname === MEMORIES)
      return route.fulfill({ json: { memories: LISTED, nextCursor: null } });
    if (url.pathname === SOURCES)
      return route.fulfill({ json: { sources: [], nextCursor: null } });
    if (url.pathname === BOTS)
      return route.fulfill({
        json: {
          bots: [{ id: "garden", name: "Garden planner", mine: true }],
          nextCursor: null,
        },
      });
    if (url.pathname.startsWith("/api/"))
      return route.fulfill({
        status: 404,
        contentType: "application/problem+json",
        body: JSON.stringify({
          type: "about:blank",
          title: "Not found",
          status: 404,
          detail: "Not found.",
        }),
      });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">${css ? `<style>${css}</style>` : ""}</head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  const drawn = async () => {
    await page.goto(`${ORIGIN}/memory`);
    // The Bot's name is in, so every line is as the person reads it.
    await page.getByText(/^From Gmail .* Formed by Garden planner/).waitFor({
      timeout: 15_000,
    });
  };
  // Styled as the app's build has it: the classes of the screen drawn once unstyled.
  if (!css) {
    await drawn();
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    css = await stylesheet([...new Set(classes)]);
  }
  await drawn();
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** The line under a memory saying where it came from, by the memory's words. */
function originOf(page: Page, content: string) {
  return page
    .locator("[data-slot=item-content]")
    .filter({ has: page.getByText(content, { exact: true }) })
    .locator("[data-slot=item-description]");
}

describe.skipIf(!asked)("Where an imported memory came from", () => {
  test("a memory imported into a Bot's memory reads Imported from Claude, never Formed by, and a Bot's own still says it formed it", async () => {
    const seen: { screen: string; lines: Record<string, string> }[] = [];
    for (const [engine, browser] of browsers)
      for (const theme of THEMES)
        for (const window of [WIDE, NARROW]) {
          const screen = `${engine}-${theme}-${window.width}`;
          const page = await open(browser, theme, window);
          try {
            const said = async (content: string) =>
              (await originOf(page, content).allTextContents()).join("\n");
            seen.push({
              screen,
              lines: {
                claudeProject: await said(
                  "Grows tomatoes in raised beds on the south fence.",
                ),
                grokBot: await said("Waters the garden before 8am in summer."),
                chatgpt: await said("Lives in Portland, Oregon."),
                formed: await said(
                  "Orders seeds from Territorial Seed Company every January.",
                ),
              },
            });
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(shots, `memory-imported-origin-${screen}.png`),
                fullPage: true,
              });
            }
          } finally {
            await page.close();
          }
        }
    expect(seen).toEqual(
      seen.map(({ screen }) => ({
        screen,
        lines: {
          claudeProject: "Imported from Claude · Only Garden planner uses it",
          grokBot: "Imported from Grok · Only Garden planner uses it",
          chatgpt: "Imported from ChatGPT · Reviewed",
          formed: `From Gmail · ${DAY} · Formed by Garden plannerNeeds review`,
        },
      })),
    );
    expect(seen.length).toBeGreaterThan(0);
  }, 180_000);
});
