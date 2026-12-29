import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { windowServerKeepsSurfaces } from "../../tests/support/macos-webkit";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { personBody } from "./accounts-api";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { conversationPage } from "./conversations-api";
import { still } from "./page-still";
import { setDefaultTimeout, test } from "./renderer-crash";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

/**
 * A conversation with a Bot starts from the Bots panel, on the Bot's own row.
 *
 * Reported from dogfooding, on the web: "you can't start a conversation with a bot from the Bot
 * panel (or at least it's confusing enough that I wasn't able to find it)". Each Bot in the panel
 * said "No conversations with this Bot yet." with nothing to click; the only way in was the Bot's
 * name, its page, and Message there. Now every Bot has a + between its name and its caret, open or
 * closed, and a Bot with none says "Start one" too (#2936). Both open home's message box with the
 * Bot in it (`/?bot=`). The caret opens and closes a Bot's conversations, as many Bots at once as
 * the person likes, kept in this browser; the Bot's name opens its page.
 *
 * Rendered in a real browser, because what was wrong is what a person sees and clicks. The strip,
 * the panel and the shell are the app's own, with the app's stylesheet
 * (bots-panel-start-conversation.fixture.tsx); only OpenBot's API is the routes below.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/bots-panel-start-conversation.test.tsx
 *
 * Chromium by default; `OPENBOT_APP_ENGINES` selects Chromium, WebKit or both.
 * With OPENBOT_APP_SHOTS=<dir> it saves the panel, light and dark, in a desktop window and a narrow
 * one with Chief of Staff open, as bots-panel-<engine>-<width>-<theme>.png. With
 * OPENBOT_APP_VIDEOS=<dir> it records the panel opening and closing Bots, light and dark,
 * as bots-panel-<engine>-<theme>.webm; in Chromium alone on a Mac outside CI, where a WebKit video
 * can crash WindowServer (tests/support/macos-webkit.ts).
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const videos = process.env.OPENBOT_APP_VIDEOS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";

const bot = (id: string, name: string, lastConversationAt: string | null) => ({
  id,
  name,
  title: "",
  roleDescription: "",
  avatarSeed: name,
  lastConversationAt,
});

/** The three Bots of the report; Chief of Staff has one conversation, the others none. */
const BOTS = [
  bot("chief-of-staff", "Chief of Staff", "2026-11-20T10:00:00.000Z"),
  bot("general-assistant", "General Assistant", null),
  bot("knowledge", "Knowledge", null),
];

const CONVERSATION = {
  id: "c-1",
  name: "",
  agentIds: ["chief-of-staff"],
  threadId: "t-c-1",
  active: true,
  lastMessageAt: "2026-11-20T10:00:00.000Z",
  summary: "Weekly priorities",
  lastMessage: "Weekly priorities",
  lastMessageAgentId: "chief-of-staff",
  createdAt: "2026-11-20T10:00:00.000Z",
  pinned: false,
  lastReadAt: "2026-11-20T10:00:00.000Z",
};

/** What the server answers: a person of a company's own OpenBot with the three Bots. */
function answer(path: string, search: URLSearchParams): unknown {
  switch (path) {
    case `${ORGANIZATION}/conversations`:
      return conversationPage(
        search.get("botId") === "chief-of-staff" ? [CONVERSATION] : [],
      );
    case `${ORGANIZATION}/bots`:
      return { bots: BOTS, nextCursor: null };
    case `${ORGANIZATION}/people/me/bot-attention`:
      return { attention: [], lastPingId: null, nextCursor: null };
    case `${ORGANIZATION}/people/me`:
      return {
        person: personBody({
          id: "dana",
          name: "Dana Whitfield",
          email: "dana@example.com",
          role: "user",
        }),
        openbotVersion: "v1.2.0",
      };
    case `${ORGANIZATION}/deployment`:
      return {
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        authProviders: [],
        ssoConfigured: false,
        ssoRequired: false,
      };
    case "/api/v2/people/me/organizations":
      return {
        organizations: [
          {
            id: "default",
            slug: "default",
            name: "Acme Freight",
            role: "user",
            personal: false,
            active: true,
          },
        ],
        canCreate: true,
        nextCursor: null,
      };
    default:
      return undefined;
  }
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "bots-panel-start-conversation.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

let script: string;
let css: string;
const engines: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  // Every class the shell, the strip, the panels and the page here can draw, read from their source.
  const sources = [
    ...["ui", "layout", "app-sidebar", "bot-profile", "agents"].flatMap((dir) =>
      readdirSync(join(APP, "src", "components", dir))
        .filter((file) => file.endsWith(".tsx"))
        .map((file) => `components/${dir}/${file}`),
    ),
    "components/browser/browser-nav-item.tsx",
    "../tests/bots-panel-start-conversation.fixture.tsx",
  ].flatMap((file) =>
    readFileSync(join(APP, "src", file), "utf8").split(/[\s"'`]+/),
  );
  css = await stylesheet([...new Set(sources)].sort());
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    engines,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of engines) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** The app opened on the Bots page, its panel beside it; in a narrow window, the sheet opened. */
async function open(
  browser: Browser,
  {
    theme = "light",
    width = 1000,
    video,
  }: { theme?: "light" | "dark"; width?: number; video?: string } = {},
): Promise<Page> {
  /*
   * A recording is one pixel to a point whatever the window's scale, so for one, the window is twice
   * the size and the page is drawn at twice its size in it (`zoom`): the same layout, as sharp as the
   * screenshots.
   */
  const scale = video ? 2 : 1;
  const viewport = {
    width: width * scale,
    height: (width < 768 ? 820 : 640) * scale,
  };
  const page = await browser.newPage({
    viewport,
    deviceScaleFactor: video ? 1 : 2,
    ...(video ? { recordVideo: { dir: video, size: viewport } } : {}),
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    const at = url.pathname;
    if (at === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"${scale === 1 ? "" : ` style="zoom: ${scale}"`}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/shell.js"></script></body></html>`,
      });
    if (at === "/shell.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (at.startsWith("/api/")) {
      const json = answer(at, url.searchParams);
      return json === undefined
        ? route.fulfill({ status: 404, json: { detail: "Not found." } })
        : route.fulfill({ json });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?${new URLSearchParams({ path: "/bots" })}`);
  await page.locator("[data-page]").waitFor();
  if (width < 768)
    await page
      .getByRole("button", { name: "Show sidebar" })
      .filter({ visible: true })
      .first()
      .click();
  // Every Bot listed, and none open.
  await panel(page).getByText("Knowledge").waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** The Bots panel, the one section panel on screen with the heading Bots. */
function panel(page: Page): Locator {
  return page.locator('[data-slot="section-panel"]', {
    has: page.getByRole("heading", { level: 2, name: "Bots" }),
  });
}

/** One Bot's entry in the panel: its row and what is open under it. */
function botItem(page: Page, name: string): Locator {
  return panel(page)
    .locator("li")
    .filter({ has: page.locator('[data-slot="bot-row"]', { hasText: name }) });
}

/** A Bot's caret, which opens and closes its conversations. */
function caret(page: Page, name: string): Locator {
  return botItem(page, name).locator('[data-slot="bot-caret"]');
}

/** A Bot's name in its row, a link to its page. */
function botName(page: Page, name: string): Locator {
  return botItem(page, name).getByRole("link", {
    name: new RegExp(`^${name}`),
  });
}

/** Where the app is now, and which Bot a new conversation there is for. */
async function where(page: Page) {
  return page.evaluate(() => {
    const shown = document.querySelector("[data-page]");
    return {
      page: shown?.getAttribute("data-page") ?? null,
      agent: shown?.getAttribute("data-agent") ?? null,
    };
  });
}

describe.skipIf(!asked)("starting a conversation from the Bots panel", () => {
  test("a Bot's caret opens its conversations and the page stays; pressed again it closes them; its name opens its page", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        const chief = botItem(page, "Chief of Staff");
        await caret(page, "Chief of Staff").click();
        await chief.getByText("Weekly priorities").waitFor();
        // Under the Bot, only its conversations: the + on its row starts a new one.
        const under = chief.locator('[data-slot="bot-row"] ~ div a');
        await expectSettled(async () => ({
          engine,
          ...(await where(page)),
          open: await caret(page, "Chief of Staff").getAttribute(
            "aria-expanded",
          ),
          rows: await under.allTextContents(),
        })).toEqual({
          engine,
          page: "/bots",
          agent: "",
          open: "true",
          rows: [expect.stringContaining("Weekly priorities")],
        });

        await caret(page, "Chief of Staff").click();
        await chief
          .getByText("Weekly priorities")
          .waitFor({ state: "detached" });
        await expectSettled(async () => ({
          engine,
          page: (await where(page)).page,
          open: await caret(page, "Chief of Staff").getAttribute(
            "aria-expanded",
          ),
        })).toEqual({ engine, page: "/bots", open: "false" });

        await botName(page, "Chief of Staff").click();
        await page.locator('[data-page="/bots/chief-of-staff"]').waitFor();
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("every Bot's row has a + between its name and its caret, the caret's size, which opens home's box for that Bot", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        const pluses = panel(page).getByRole("link", {
          name: /^New conversation with /,
        });
        await expectSettled(async () => ({
          engine,
          pluses: await pluses.count(),
        })).toEqual({ engine, pluses: 3 });
        const chief = botItem(page, "Chief of Staff");
        const plus = chief.getByRole("link", {
          name: "New conversation with Chief of Staff",
        });
        await still(page);
        const [nameBox, plusBox, caretBox] = await Promise.all([
          steadyBox(botName(page, "Chief of Staff")),
          steadyBox(plus),
          steadyBox(caret(page, "Chief of Staff")),
        ]);
        expect({
          engine,
          between:
            (nameBox?.x ?? 0) < (plusBox?.x ?? 0) &&
            (plusBox?.x ?? 0) < (caretBox?.x ?? 0),
          sameLine: plusBox?.y === caretBox?.y,
          sameSize:
            plusBox?.width === caretBox?.width &&
            plusBox?.height === caretBox?.height,
        }).toEqual({ engine, between: true, sameLine: true, sameSize: true });
        // A square with a hover of its own, filled when the pointer is on it.
        await page.mouse.move(900, 600);
        await still(page);
        const rest = await plus.evaluate(
          (link) => getComputedStyle(link).backgroundColor,
        );
        await plus.hover();
        // Read once its colour has finished changing (`transition-colors`).
        await still(page);
        const hovered = await plus.evaluate(
          (link) => getComputedStyle(link).backgroundColor,
        );
        expect({ engine, hovers: hovered !== rest }).toEqual({
          engine,
          hovers: true,
        });

        await plus.click();
        await page.locator('[data-page="/"]').waitFor();
        expect({ engine, ...(await where(page)) }).toEqual({
          engine,
          page: "/",
          agent: "chief-of-staff",
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("a Bot with no conversations says Start one, which opens home's box for that Bot", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        const general = botItem(page, "General Assistant");
        await caret(page, "General Assistant").click();
        const start = general.getByRole("link", {
          name: "Start one with General Assistant",
        });
        await start.waitFor();
        expect({
          engine,
          says: await start.evaluate((link) => link.parentElement?.textContent),
        }).toEqual({
          engine,
          says: "No conversations with this Bot yet. Start one.",
        });
        // A link in the sentence, drawn as the app's other inline links: underlined, muted text.
        expect(
          await start.evaluate((link) => {
            const style = getComputedStyle(link);
            const sentence = getComputedStyle(link.parentElement as Element);
            return {
              underlined: style.textDecorationLine.includes("underline"),
              sameColour: style.color === sentence.color,
              // Never split over two lines, where it reads as two links.
              oneLine: link.getClientRects().length === 1,
            };
          }),
        ).toEqual({ underlined: true, sameColour: true, oneLine: true });
        await start.click();
        await page.locator('[data-page="/"]').waitFor();
        expect({ engine, ...(await where(page)) }).toEqual({
          engine,
          page: "/",
          agent: "general-assistant",
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  /*
   * A Bot's conversations grow out of its row as it opens and shrink back as it closes, so a press
   * reads as one list moving rather than rows jumping. With reduced motion they arrive at their
   * height at once, and only fade.
   */
  test("opening a Bot grows its conversations from its row, and closing it shrinks them; reduced motion does not move them", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        /** The list's height under each Bot, read every frame for `frames` frames after `press`. */
        const heights = (press: string, names: string[], frames = 30) =>
          page.evaluate(
            async ({ press, names, frames }) => {
              const item = (name: string) =>
                [...document.querySelectorAll("li")].find((each) =>
                  each
                    .querySelector('[data-slot="bot-row"]')
                    ?.textContent?.includes(name),
                );
              const height = (name: string) =>
                Math.round(
                  item(name)?.children[1]?.getBoundingClientRect().height ?? 0,
                );
              item(press)
                ?.querySelector<HTMLButtonElement>('[data-slot="bot-caret"]')
                ?.click();
              const read: number[][] = [];
              for (let frame = 0; frame < frames; frame++) {
                await new Promise((done) => requestAnimationFrame(done));
                read.push(names.map(height));
              }
              return read;
            },
            { press, names, frames },
          );
        const chief = botItem(page, "Chief of Staff");
        /** Opened once and closed again, so its conversations are read and the list is its height. */
        const readied = async () => {
          await caret(page, "Chief of Staff").click();
          await chief.getByText("Weekly priorities").waitFor();
          await still(page);
          const full = Math.round(
            (await steadyBox(chief.locator('[data-slot="bot-row"] + div')))
              ?.height ?? 0,
          );
          await caret(page, "Chief of Staff").click();
          await chief
            .getByText("Weekly priorities")
            .waitFor({ state: "detached" });
          await still(page);
          return full;
        };
        const full = await readied();
        const between = (value: number) => value > 0 && value < full;
        const opening = await heights("Chief of Staff", ["Chief of Staff"]);
        expect({
          engine,
          grew: opening.some(([value]) => between(value ?? 0)),
          // Never past its rows, and settled at their height.
          never: opening.every(([value]) => (value ?? 0) <= full),
          settled: opening.at(-1)?.[0],
        }).toEqual({ engine, grew: true, never: true, settled: full });

        const closing = await heights("Chief of Staff", ["Chief of Staff"]);
        expect({
          engine,
          shrank: closing.some(([value]) => between(value ?? 0)),
          closed: closing.at(-1)?.[0],
        }).toEqual({ engine, shrank: true, closed: 0 });

        // Read once, when a row is drawn: reloaded with reduced motion asked for.
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.reload();
        await panel(page).getByText("Knowledge").waitFor();
        const reducedFull = await readied();
        const reduced = await heights("Chief of Staff", ["Chief of Staff"], 3);
        expect({ engine, first: reduced[0]?.[0] }).toEqual({
          engine,
          first: reducedFull,
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("every Bot has its caret in one column, turned while closed, with a hover of its own", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        await caret(page, "Chief of Staff").click();
        await botItem(page, "Chief of Staff")
          .getByText("Weekly priorities")
          .waitFor();
        await still(page);
        const turn = (name: string) =>
          caret(page, name)
            .locator("svg")
            .evaluate((element) => getComputedStyle(element).rotate);
        const boxes = await Promise.all(
          ["Chief of Staff", "General Assistant", "Knowledge"].map((name) =>
            steadyBox(caret(page, name)),
          ),
        );
        expect({
          engine,
          lefts: boxes.map((box) => box?.x),
          widths: boxes.map((box) => box?.width),
          turns: [
            await turn("Chief of Staff"),
            await turn("General Assistant"),
          ],
        }).toEqual({
          engine,
          lefts: Array(3).fill(boxes[0]?.x),
          widths: Array(3).fill(boxes[0]?.width),
          turns: ["none", "-90deg"],
        });
        const colour = () =>
          caret(page, "General Assistant").evaluate(
            (element) => getComputedStyle(element).color,
          );
        await page.mouse.move(900, 600);
        await still(page);
        const rest = await colour();
        await caret(page, "General Assistant").hover();
        // Read once its colour has finished changing (`transition-colors`).
        await still(page);
        expect({ engine, hovers: (await colour()) !== rest }).toEqual({
          engine,
          hovers: true,
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  /*
   * Reported with a screenshot (#2936): the line down the side of an open Bot's conversations ran
   * into the orb of the Bot under it.
   */
  test("the line beside an open Bot's conversations stops clear of the next Bot's orb", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        await caret(page, "Chief of Staff").click();
        const chief = botItem(page, "Chief of Staff");
        await chief.getByText("Weekly priorities").waitFor();
        await still(page);
        const line = await steadyBox(
          chief.locator('[data-slot="bot-conversations"]'),
        );
        const orb = await steadyBox(
          botItem(page, "General Assistant").locator(".bot-orb"),
        );
        const gap = (orb?.y ?? 0) - ((line?.y ?? 0) + (line?.height ?? 0));
        expect({ engine, clear: gap >= 12 }).toEqual({ engine, clear: true });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("as many Bots are open as the person opened, and this browser keeps them open after a reload", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        const chief = botItem(page, "Chief of Staff");
        const general = botItem(page, "General Assistant");
        await caret(page, "Chief of Staff").click();
        await chief.getByText("Weekly priorities").waitFor();
        await caret(page, "General Assistant").click();
        await general
          .getByText("No conversations with this Bot yet.")
          .waitFor();
        const opened = async () => ({
          engine,
          chief: await chief.getByText("Weekly priorities").count(),
          general: await general
            .getByText("No conversations with this Bot yet.")
            .count(),
          knowledge: await caret(page, "Knowledge").getAttribute(
            "aria-expanded",
          ),
        });
        await expectSettled(opened).toEqual({
          engine,
          chief: 1,
          general: 1,
          knowledge: "false",
        });

        await page.reload();
        await chief.getByText("Weekly priorities").waitFor();
        await expectSettled(opened).toEqual({
          engine,
          chief: 1,
          general: 1,
          knowledge: "false",
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("in a narrow window, Start one closes the sidebar over home's box for that Bot", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, { width: 400 });
      try {
        await caret(page, "Knowledge").click();
        await botItem(page, "Knowledge")
          .getByRole("link", { name: "Start one with Knowledge" })
          .click();
        await page.locator('[data-page="/"]').waitFor();
        await page
          .locator('[data-slot="sidebar"][data-mobile="true"]')
          .waitFor({ state: "detached" });
        expect({ engine, ...(await where(page)) }).toEqual({
          engine,
          page: "/",
          agent: "knowledge",
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  /*
   * Found while checking imports (12 Dec): with a Bot open in the panel, narrowing the window to the
   * sheet and widening it again closed the Bot. A narrow window draws the panels in the sheet
   * instead, which made them anew and dropped what they held. The open Bots are kept in this
   * browser's storage (lib/bots/panel.ts), and the searches above the sidebar (lib/kept-state.tsx).
   */
  test("the open Bot and the search stay as they were through a narrow window and back", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        const chief = botItem(page, "Chief of Staff");
        await caret(page, "Chief of Staff").click();
        await chief.getByText("Weekly priorities").waitFor();
        const search = panel(page).getByRole("searchbox", {
          name: "Search Bots",
        });
        await search.fill("chief");
        await expectSettled(async () => ({
          engine,
          others: await botItem(page, "Knowledge").count(),
        })).toEqual({ engine, others: 0 });

        // Narrowed: the sidebar is a sheet, shut until the person opens it.
        await page.setViewportSize({ width: 400, height: 820 });
        await page
          .locator('[data-slot="sidebar"][data-mobile="true"]')
          .waitFor({ state: "detached" });
        await page
          .getByRole("button", { name: "Show sidebar" })
          .filter({ visible: true })
          .first()
          .click();
        await chief.getByText("Weekly priorities").waitFor();
        await page.keyboard.press("Escape");
        await page
          .locator('[data-slot="sidebar"][data-mobile="true"]')
          .waitFor({ state: "detached" });

        // Wide again: the panel beside the page, as it was left.
        await page.setViewportSize({ width: 1000, height: 640 });
        await chief.getByText("Weekly priorities").waitFor();
        await expectSettled(async () => ({
          engine,
          open: await caret(page, "Chief of Staff").getAttribute(
            "aria-expanded",
          ),
          search: await panel(page)
            .getByRole("searchbox", { name: "Search Bots" })
            .inputValue(),
          others: await botItem(page, "Knowledge").count(),
        })).toEqual({ engine, open: "true", search: "chief", others: 0 });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test.skipIf(!videos)(
    "videos of the Bots panel opening and closing Bots, light and dark",
    async () => {
      if (!videos) return;
      mkdirSync(videos, { recursive: true });
      for (const [engine, browser] of engines) {
        // A WebKit video on a Mac outside CI can crash WindowServer (tests/support/macos-webkit.ts).
        if (engine === "webkit" && windowServerKeepsSurfaces()) {
          console.warn(
            "No WebKit videos on a Mac outside CI: WindowServer keeps every frame WebKit films.",
          );
          continue;
        }
        // Once without a camera first: the first page a browser opens is slow to answer a press.
        await (await open(browser)).close();
        for (const theme of ["light", "dark"] as const) {
          const page = await open(browser, { theme, video: videos });
          const pause = (ms: number) => page.waitForTimeout(ms);
          /** The pointer to the middle of what it presses, and a press there, as a person would. */
          const press = async (target: Locator) => {
            const box = await steadyBox(target);
            if (!box) throw new Error("nothing to press");
            await page.mouse.move(
              box.x + box.width / 2,
              box.y + box.height / 2,
              { steps: 12 },
            );
            await pause(250);
            await page.mouse.down();
            await page.mouse.up();
            await pause(900);
          };
          try {
            await page.mouse.move(700, 500);
            await pause(800);
            await press(caret(page, "Chief of Staff"));
            await press(caret(page, "General Assistant"));
            await press(caret(page, "Chief of Staff"));
            await press(caret(page, "Knowledge"));
            await press(caret(page, "Chief of Staff"));
            await press(
              botItem(page, "Chief of Staff").getByRole("link", {
                name: "New conversation with Chief of Staff",
              }),
            );
            await pause(600);
          } finally {
            const video = page.video();
            await page.close();
            await video?.saveAs(
              join(videos, `bots-panel-${engine}-${theme}.webm`),
            );
            await video?.delete();
          }
        }
      }
    },
    240_000,
  );

  test.skipIf(!shots)(
    "screenshots of the Bots panel, light and dark, in a desktop window and a narrow one",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      for (const [engine, browser] of engines) {
        for (const width of [1000, 400]) {
          for (const theme of ["light", "dark"] as const) {
            const page = await open(browser, { theme, width });
            try {
              // Chief of Staff open, with its conversation under it.
              await caret(page, "Chief of Staff").click();
              await botItem(page, "Chief of Staff")
                .getByText("Weekly priorities")
                .waitFor();
              await page.mouse.move(width - 5, 600);
              await still(page);
              await page.screenshot({
                path: join(
                  shots,
                  `bots-panel-${engine}-${width < 768 ? "narrow" : "desktop"}-${theme}.png`,
                ),
                clip:
                  width < 768
                    ? { x: 0, y: 0, width, height: 520 }
                    : { x: 0, y: 0, width: 520, height: 460 },
                animations: "disabled",
              });
            } finally {
              await page.close();
            }
          }
        }
      }
    },
    240_000,
  );
});
