import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Browser,
  BrowserContextOptions,
  Locator,
  Page,
} from "playwright-core";
import { compile } from "tailwindcss";
import { windowServerKeepsSurfaces } from "../../tests/support/macos-webkit";
import { personBody } from "./accounts-api";
import { launchBrowserEngines } from "./browser-engines";
import { conversationPage } from "./conversations-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A conversation with a Bot starts from the Bots panel, by pressing the Bot.
 *
 * Reported from dogfooding, on the web: "you can't start a conversation with a bot from the Bot
 * panel (or at least it's confusing enough that I wasn't able to find it)". Each Bot in the panel
 * said "No conversations with this Bot yet." with nothing to click; the only way in was the Bot's
 * name, its page, and Message there. Now pressing a Bot opens it in the panel, the only one open,
 * with its New conversation row first under it, which opens home's message box with the Bot in it
 * for good (`/?bot=`), selected as a conversation's row is while it is open. Pressing the open Bot
 * again closes it; its page is the gear on its row.
 *
 * Rendered in a real browser, because what was wrong is what a person sees and clicks. The strip,
 * the panel and the shell are the app's own, with the app's stylesheet
 * (bots-panel-start-conversation.fixture.tsx); only OpenBot's API is the routes below.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/bots-panel-start-conversation.test.tsx
 *
 * Chromium by default; `OPENBOT_APP_ENGINES` selects Chromium, WebKit or both.
 * With OPENBOT_APP_SHOTS=<dir> it saves the panel, light and dark, in a desktop window with Chief of
 * Staff pressed and a narrow one, as bots-panel-<engine>-<width>-<theme>.png. With
 * OPENBOT_APP_VIDEOS=<dir> it records the panel opening, switching and closing Bots, light and dark,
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

/**
 * What the server answers: a person of a company's own OpenBot with the three Bots. Chief of Staff's
 * one conversation is in Chats too, the list of every conversation, read with no Bot.
 */
function answer(path: string, search: URLSearchParams): unknown {
  switch (path) {
    case `${ORGANIZATION}/conversations`: {
      const botId = search.get("botId");
      return conversationPage(
        botId === null || botId === "chief-of-staff" ? [CONVERSATION] : [],
      );
    }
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
  const built = await Bun.build({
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
/** A phone's screen, touch and pointer, in each engine: Safari's on an iPhone, Chrome's on a Pixel. */
const phones: Record<string, BrowserContextOptions> = {};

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
    /*
     * Split at single quotes too, for a string in them, and not, for a class that holds them: the
     * button's own `[&_svg:not([class*='size-'])]:size-4`, which sizes its icon as the app's build
     * does.
     */
    readFileSync(join(APP, "src", file), "utf8")
      .split(/[\s"`]+/)
      .flatMap((word) => [word, ...word.split("'")]),
  );
  css = await stylesheet([...new Set(sources)].sort());
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    engines,
  );
  for (const [engine] of engines) {
    const { defaultBrowserType: _, ...phone } =
      playwright.devices[engine === "webkit" ? "iPhone 15" : "Pixel 7"];
    phones[engine] = phone;
  }
}, 120_000);

afterAll(async () => {
  for (const [, browser] of engines) await browser.close();
});

/**
 * The app opened on the Bots page, its panel beside it; in a narrow window, the sheet opened. On a
 * `phone` (the engine's: see `phones`), the phone's screen, touch and pointer, the sheet opened.
 */
async function open(
  browser: Browser,
  {
    theme = "light",
    width: windowWidth = 1000,
    video,
    phone,
  }: {
    theme?: "light" | "dark";
    width?: number;
    video?: string;
    phone?: string;
  } = {},
): Promise<Page> {
  const device = phone ? phones[phone] : undefined;
  const width = device?.viewport?.width ?? windowWidth;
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
  const page = await browser.newPage(
    device ?? {
      viewport,
      deviceScaleFactor: video ? 1 : 2,
      ...(video ? { recordVideo: { dir: video, size: viewport } } : {}),
    },
  );
  page.on("pageerror", (error) => console.error(error));
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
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
    const font = join(figtree, at.split("/").pop() ?? "");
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

/** A Bot's own button in its row, which opens and closes it: not its gear, "<Bot> settings". */
function botLink(page: Page, name: string): Locator {
  return botItem(page, name).getByRole("button", {
    name: new RegExp(`^${name}(?!.* settings$)`),
  });
}

/** A control's box, width × height, in whole points. */
async function sizeOf(control: Locator): Promise<string | null> {
  const box = await control.boundingBox();
  return box ? `${Math.round(box.width)}×${Math.round(box.height)}` : null;
}

/**
 * What a finger or a mouse gets in the Bots panel with Chief of Staff open: each row's height, the
 * gear's and New Bot's boxes, and the words' size.
 */
async function sidebarSizes(page: Page) {
  return page.evaluate(() => {
    const height = (element: Element | null | undefined) =>
      element ? Math.round(element.getBoundingClientRect().height) : null;
    const box = (element: Element | null | undefined) => {
      if (!element) return null;
      const { width, height } = element.getBoundingClientRect();
      return `${Math.round(width)}×${Math.round(height)}`;
    };
    const words = (element: Element | null | undefined) =>
      element ? getComputedStyle(element).fontSize : null;
    const chief = [...document.querySelectorAll("li")].find((each) =>
      each
        .querySelector('[data-slot="bot-row"]')
        ?.textContent?.includes("Chief of Staff"),
    );
    const bot = chief?.querySelector('[data-slot="bot-row"] button');
    const fresh = chief?.querySelector(
      'a[aria-label="New conversation with Chief of Staff"]',
    );
    const conversation = chief?.querySelector(
      '[data-slot="bot-conversation-row"]',
    );
    const icon = (element: Element | null | undefined) =>
      element?.querySelector("svg")
        ? Math.round(
            element.querySelector("svg")?.getBoundingClientRect().width ?? 0,
          )
        : null;
    // The sheet's strip in the sheet, the sidebar's beside the page.
    const sidebar =
      document.querySelector('[data-slot="sidebar"][data-mobile="true"]') ??
      document;
    return {
      bot: height(bot),
      botName: words(bot),
      gear: box(
        chief?.querySelector('a[aria-label="Chief of Staff settings"]'),
      ),
      newConversation: height(fresh),
      newConversationWords: words(fresh),
      conversation: height(conversation),
      conversationTitle: words(conversation?.querySelector("[title]")),
      newBot: box(document.querySelector('[aria-label="New Bot"]')),
      // The glyphs in those squares, the search field, and the strip's icons.
      gearIcon: icon(
        chief?.querySelector('a[aria-label="Chief of Staff settings"]'),
      ),
      newBotIcon: icon(document.querySelector('[aria-label="New Bot"]')),
      search: height(
        document
          .querySelector('input[aria-label="Search Bots"]')
          ?.closest('[data-slot="input-group"]'),
      ),
      stripIcon: icon(
        sidebar.querySelector('[data-slot="strip"] [data-slot="strip-icon"]'),
      ),
    };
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
  test("pressing a Bot opens it and the page stays; New conversation opens home's box for it, selected as a conversation is; pressing the Bot again closes it", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        const chief = botItem(page, "Chief of Staff");
        await botLink(page, "Chief of Staff").click();
        await chief.getByText("Weekly priorities").waitFor();
        expect({ engine, ...(await where(page)) }).toEqual({
          engine,
          page: "/bots",
          agent: "",
        });
        const under = chief.locator('[data-slot="bot-row"] ~ div a');
        expect({ engine, rows: await under.allTextContents() }).toEqual({
          engine,
          rows: [
            "New conversation",
            expect.stringContaining("Weekly priorities"),
          ],
        });
        // The same row as Show more, the one other row in that list that is not a conversation.
        const fresh = chief.getByRole("link", {
          name: "New conversation with Chief of Staff",
        });
        await still(page);
        const [rowBox, conversationBox] = await Promise.all([
          fresh.boundingBox(),
          chief.locator('[data-slot="bot-conversation-row"]').boundingBox(),
        ]);
        expect({
          engine,
          sameLeft: rowBox?.x === conversationBox?.x,
          sameWidth: rowBox?.width === conversationBox?.width,
        }).toEqual({ engine, sameLeft: true, sameWidth: true });

        await fresh.click();
        await page.locator('[data-page="/"]').waitFor();
        expect({
          engine,
          ...(await where(page)),
          selected: await fresh.getAttribute("data-status"),
        }).toEqual({
          engine,
          page: "/",
          agent: "chief-of-staff",
          selected: "active",
        });

        // Selected as a conversation's row is while it is open: the same fill and the same words' colour.
        const look = (row: Locator) =>
          row.evaluate((element) => {
            const style = getComputedStyle(element);
            return { fill: style.backgroundColor, words: style.color };
          });
        await page.mouse.move(900, 600);
        await still(page);
        const freshLook = await look(fresh);
        const conversation = chief.locator(
          '[data-slot="bot-conversation-row"]',
        );
        await conversation.click();
        await page.locator('[data-page="/channel/c-1"]').waitFor();
        await page.mouse.move(900, 600);
        await still(page);
        expect({ engine, look: freshLook }).toEqual({
          engine,
          look: await look(conversation),
        });

        // Pressed again, open, anywhere on its row but the gear: it closes, and the page stays.
        const row = chief.locator('[data-slot="bot-row"]');
        const box = await row.boundingBox();
        await page.mouse.click(
          (box?.x ?? 0) + (box?.width ?? 0) - 4,
          (box?.y ?? 0) + (box?.height ?? 0) / 2,
        );
        await chief
          .getByText("Weekly priorities")
          .waitFor({ state: "detached" });
        expect({
          engine,
          ...(await where(page)),
          open: await botLink(page, "Chief of Staff").getAttribute(
            "aria-expanded",
          ),
        }).toEqual({
          engine,
          page: "/channel/c-1",
          agent: "",
          open: "false",
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  /*
   * A Bot's conversations grow out of its row as it opens and shrink back as it closes, so pressing
   * another Bot reads as one list moving rather than rows jumping. With reduced motion they arrive
   * at their height at once, and only fade.
   */
  test("opening a Bot grows its conversations from its row, and pressing another shrinks it as the other grows; reduced motion does not move them", async () => {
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
                ?.querySelector<HTMLButtonElement>("button[aria-expanded]")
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
          await botLink(page, "Chief of Staff").click();
          await chief.getByText("Weekly priorities").waitFor();
          await still(page);
          const full = Math.round(
            (await chief.locator('[data-slot="bot-row"] + div').boundingBox())
              ?.height ?? 0,
          );
          await botLink(page, "Chief of Staff").click();
          await chief
            .getByText("Weekly priorities")
            .waitFor({ state: "detached" });
          await still(page);
          return full;
        };
        const full = await readied();
        const opening = await heights("Chief of Staff", ["Chief of Staff"]);
        const between = (value: number) => value > 0 && value < full;
        expect({
          engine,
          grew: opening.some(([value]) => between(value ?? 0)),
          // Never past its rows, and settled at their height.
          never: opening.every(([value]) => (value ?? 0) <= full),
          settled: opening.at(-1)?.[0],
        }).toEqual({ engine, grew: true, never: true, settled: full });

        const switching = await heights("General Assistant", [
          "Chief of Staff",
          "General Assistant",
        ]);
        expect({
          engine,
          shrank: switching.some(([value]) => between(value ?? 0)),
          closed: switching.at(-1)?.[0],
          bothMoving: switching.some(
            ([closing, opening]) => (closing ?? 0) > 0 && (opening ?? 0) > 0,
          ),
        }).toEqual({ engine, shrank: true, closed: 0, bothMoving: true });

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

  test("only the open Bot has a gear, between its name and its caret, the caret's size, and it opens the Bot's page", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        const gears = panel(page).getByRole("link", { name: / settings$/ });
        expect({ engine, closed: await gears.count() }).toEqual({
          engine,
          closed: 0,
        });
        const chief = botItem(page, "Chief of Staff");
        await botLink(page, "Chief of Staff").click();
        const gear = chief.getByRole("link", {
          name: "Chief of Staff settings",
        });
        await gear.waitFor();
        await still(page);
        const caret = chief.locator('[data-slot="bot-caret"]');
        const [nameBox, gearBox, caretBox] = await Promise.all([
          botLink(page, "Chief of Staff").boundingBox(),
          gear.boundingBox(),
          caret.boundingBox(),
        ]);
        expect({
          engine,
          gears: await gears.count(),
          between:
            (nameBox?.x ?? 0) < (gearBox?.x ?? 0) &&
            (gearBox?.x ?? 0) < (caretBox?.x ?? 0),
          sameLine: gearBox?.y === caretBox?.y,
          sameSize:
            gearBox?.width === caretBox?.width &&
            gearBox?.height === caretBox?.height,
        }).toEqual({
          engine,
          gears: 1,
          between: true,
          sameLine: true,
          sameSize: true,
        });
        // A square with a hover of its own, filled when the pointer is on it.
        await page.mouse.move(900, 600);
        await still(page);
        const rest = await gear.evaluate(
          (link) => getComputedStyle(link).backgroundColor,
        );
        await gear.hover();
        // Read once its colour has finished changing (`transition-colors`).
        await still(page);
        const hovered = await gear.evaluate(
          (link) => getComputedStyle(link).backgroundColor,
        );
        expect({ engine, hovers: hovered !== rest }).toEqual({
          engine,
          hovers: true,
        });

        await gear.click();
        await page.locator('[data-page="/bots/chief-of-staff"]').waitFor();
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("every Bot has its caret in one column: light while closed, full colour open or hovered, turned while closed, and pressing it opens the Bot", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        await botLink(page, "Chief of Staff").click();
        await botItem(page, "Chief of Staff")
          .getByText("Weekly priorities")
          .waitFor();
        await still(page);
        const caret = (name: string) =>
          botItem(page, name).locator('[data-slot="bot-caret"]');
        const colour = (name: string) =>
          caret(name).evaluate((element) => getComputedStyle(element).color);
        const turn = (name: string) =>
          caret(name)
            .locator("svg")
            .evaluate((element) => getComputedStyle(element).rotate);
        const boxes = await Promise.all(
          ["Chief of Staff", "General Assistant", "Knowledge"].map((name) =>
            caret(name).boundingBox(),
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
        await page.mouse.move(900, 600);
        await still(page);
        const open = await colour("Chief of Staff");
        const closed = await colour("General Assistant");
        await botLink(page, "General Assistant").hover();
        // Read once its colour has finished changing (`transition-colors`).
        await still(page);
        const hovered = await colour("General Assistant");
        expect({ engine, light: closed !== open, hovered }).toEqual({
          engine,
          light: true,
          hovered: open,
        });

        // No button of its own: pressing it presses the Bot, which opens it.
        await caret("General Assistant").click({ force: true });
        await botItem(page, "General Assistant")
          .getByText("No conversations with this Bot yet.", { exact: true })
          .waitFor();
        expect({
          engine,
          open: await botLink(page, "General Assistant").getAttribute(
            "aria-expanded",
          ),
        }).toEqual({ engine, open: "true" });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  /* #2936's + started a conversation from a Bot's row; New conversation under the open Bot does. */
  test("no Bot's row has a +", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        await botLink(page, "Chief of Staff").click();
        await botItem(page, "Chief of Staff")
          .getByText("Weekly priorities")
          .waitFor();
        expect({
          engine,
          pluses: await panel(page)
            .locator('[data-slot="bot-row"] a[href^="/channel/new"]')
            .count(),
        }).toEqual({ engine, pluses: 0 });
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
        await botLink(page, "Chief of Staff").click();
        const chief = botItem(page, "Chief of Staff");
        await chief.getByText("Weekly priorities").waitFor();
        await still(page);
        const line = await chief
          .locator('[data-slot="bot-conversations"]')
          .boundingBox();
        const orb = await botItem(page, "General Assistant")
          .locator(".bot-orb")
          .boundingBox();
        const gap = (orb?.y ?? 0) - ((line?.y ?? 0) + (line?.height ?? 0));
        expect({ engine, clear: gap >= 12 }).toEqual({ engine, clear: true });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("one Bot is open at a time, and a Bot with no conversations says so with nothing more to press", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        const chief = botItem(page, "Chief of Staff");
        const general = botItem(page, "General Assistant");
        await botLink(page, "Chief of Staff").click();
        await chief.getByText("Weekly priorities").waitFor();
        await botLink(page, "General Assistant").click();
        await general
          .getByText("No conversations with this Bot yet.", { exact: true })
          .waitFor();
        await chief
          .getByText("Weekly priorities")
          .waitFor({ state: "detached" });
        // The gear fades out with the Bot it was on.
        await still(page);
        expect({
          engine,
          page: (await where(page)).page,
          linksInSentence: await general.locator("p a").count(),
          gears: await panel(page)
            .getByRole("link", { name: / settings$/ })
            .evaluateAll((links) =>
              links.map((link) => link.getAttribute("aria-label")),
            ),
        }).toEqual({
          engine,
          page: "/bots",
          linksInSentence: 0,
          gears: ["General Assistant settings"],
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("in a narrow window, a Bot's New conversation closes the sidebar over home's box for it", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, { width: 400 });
      try {
        await botLink(page, "Knowledge").click();
        const fresh = botItem(page, "Knowledge").getByRole("link", {
          name: "New conversation with Knowledge",
        });
        await fresh.click();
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
   * On a phone the sidebar's rows were a mouse's size: a conversation 32px tall, a Bot 36px, New
   * conversation 28px, the gear 36px, the words 14px. On a phone or in a narrow window (a finger the
   * pointer, or the sidebar a sheet) each is 44px, the smallest a fingertip lands on surely (Apple's
   * 44pt, WCAG's 44px), the words a size up, a conversation's orb too; the toggle that brings the
   * sidebar back is 40px, as the buttons in a conversation's top bar are. The glyphs in the squares
   * are 20px, the strip's 24px, and the search field 44px. The sheet is the screen less 48px (up to
   * 24rem), not three quarters of it (295px on an iPhone 15), so the larger names fit beside the
   * strip. In a wide window with a mouse every one keeps its size.
   *
   * Bots on the strip, in the sheet, switches it to the Bots list and the sheet stays open over the
   * same page, as Chats does; in a wide window it goes to the Bots page with the list beside it.
   */
  test("on a phone or in a narrow window, the sidebar's rows, the gear and its buttons are a fingertip's size, the sheet a little wider, a tap does what a press does, and Bots keeps the sheet open on its list; in a wide window they keep their size", async () => {
    const FINGER = {
      bot: 44,
      botName: "16px",
      gear: "44×44",
      newConversation: 44,
      newConversationWords: "16px",
      conversation: 44,
      conversationTitle: "16px",
      newBot: "44×44",
      gearIcon: 20,
      newBotIcon: 20,
      search: 44,
      stripIcon: 24,
    };
    const MOUSE = {
      bot: 36,
      botName: "14px",
      gear: "36×36",
      newConversation: 28,
      newConversationWords: "14px",
      conversation: 32,
      conversationTitle: "14px",
      newBot: "32×32",
      gearIcon: 16,
      newBotIcon: 16,
      search: 36,
      stripIcon: 20,
    };
    for (const [engine, browser] of engines) {
      for (const device of ["phone", "narrow window", "wide window"] as const) {
        const touch = device === "phone";
        // The sheet, on a phone or in a narrow window: the sizes a finger gets.
        const sheet = device !== "wide window";
        const page = await open(
          browser,
          touch ? { phone: engine } : { width: sheet ? 400 : 1000 },
        );
        const press = (target: Locator) =>
          touch ? target.tap() : target.click();
        try {
          expect({
            engine,
            device,
            finger: await page.evaluate(
              () => matchMedia("(pointer: coarse)").matches,
            ),
          }).toEqual({ engine, device, finger: touch });
          expect({
            engine,
            device,
            sheet: sheet
              ? await sizeOf(
                  page.locator('[data-slot="sidebar"][data-mobile="true"]'),
                ).then((box) => box?.split("×")[0])
              : null,
          }).toEqual({
            engine,
            device,
            // The screen less 48px, a fingertip of page beside it, up to 24rem.
            sheet: sheet
              ? String(Math.min(384, (page.viewportSize()?.width ?? 0) - 48))
              : null,
          });

          await press(botLink(page, "Chief of Staff"));
          const chief = botItem(page, "Chief of Staff");
          await chief.getByText("Weekly priorities").waitFor();
          await still(page);
          expect({ engine, device, sizes: await sidebarSizes(page) }).toEqual({
            engine,
            device,
            sizes: sheet ? FINGER : MOUSE,
          });

          // A conversation's row opens it; in the sheet, the sheet closes over it.
          await press(chief.locator('[data-slot="bot-conversation-row"]'));
          await page.locator('[data-page="/channel/c-1"]').waitFor();
          if (sheet)
            await page
              .locator('[data-slot="sidebar"][data-mobile="true"]')
              .waitFor({ state: "detached" });
          const toggle = page
            .getByRole("button", { name: "Show sidebar" })
            .filter({ visible: true })
            .first();
          expect({
            engine,
            device,
            toggle: sheet ? await sizeOf(toggle) : null,
          }).toEqual({
            engine,
            device,
            toggle: sheet ? "40×40" : null,
          });

          // Chats lists the same conversation, one line, at the same height, its avatar a size up.
          if (sheet) {
            await press(toggle);
            await page
              .locator('[data-slot="sidebar"][data-mobile="true"]')
              .waitFor();
          }
          await press(page.getByRole("button", { name: "Chats" }));
          const chats = page.locator('[data-slot="section-panel"]', {
            has: page.getByRole("heading", { level: 2, name: "Conversations" }),
          });
          const row = chats.locator('a[href="/channel/c-1"]');
          await row.waitFor();
          await still(page);
          expect({
            engine,
            device,
            chats: await row.evaluate((link) => ({
              row: Math.round(link.getBoundingClientRect().height),
              // The Bot's avatar, before the title: an orb, or here a face (no `?look=orb`).
              avatar: Math.round(
                link.querySelector(".shrink-0")?.getBoundingClientRect()
                  .width ?? 0,
              ),
              title: getComputedStyle(link.querySelector("[title]") ?? link)
                .fontSize,
            })),
          }).toEqual({
            engine,
            device,
            chats: sheet
              ? { row: 44, avatar: 24, title: "16px" }
              : { row: 32, avatar: 20, title: "14px" },
          });

          // Bots on the strip: in the sheet, the Bots list, the sheet open over the same page.
          await press(
            page
              .getByRole("navigation", { name: "Sections" })
              .locator('[data-slot="strip-label"]')
              .getByText("Bots", { exact: true })
              .filter({ visible: true })
              .first(),
          );
          if (sheet) {
            await panel(page).getByText("Knowledge").waitFor();
            await still(page);
          } else await page.locator('[data-page="/bots"]').waitFor();
          expect({
            engine,
            device,
            page: (await where(page)).page,
            sheet: await page
              .locator('[data-slot="sidebar"][data-mobile="true"]')
              .count(),
          }).toEqual({
            engine,
            device,
            page: sheet ? "/channel/c-1" : "/bots",
            sheet: sheet ? 1 : 0,
          });
        } finally {
          await page.close();
        }
      }
    }
  }, 180_000);

  test.skipIf(!videos)(
    "videos of the Bots panel opening, switching and closing Bots, light and dark",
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
          /** The pointer to a Bot, and a press there, as a person would. */
          const press = async (target: Locator) => {
            const box = await target.boundingBox();
            if (!box) throw new Error("nothing to press");
            await page.mouse.move(box.x + 60, box.y + box.height / 2, {
              steps: 12,
            });
            await pause(250);
            await page.mouse.down();
            await page.mouse.up();
            await pause(900);
          };
          try {
            await page.mouse.move(700, 500);
            await pause(800);
            await press(botLink(page, "Chief of Staff"));
            await press(botLink(page, "General Assistant"));
            await press(botLink(page, "Chief of Staff"));
            await press(botLink(page, "Chief of Staff"));
            await press(botLink(page, "Knowledge"));
            await press(botLink(page, "Chief of Staff"));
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
              // Pressed, open with its gear; the narrow sheet closes when a Bot is pressed.
              if (width >= 768) {
                await botLink(page, "Chief of Staff").click();
                await botItem(page, "Chief of Staff")
                  .getByText("Weekly priorities")
                  .waitFor();
              }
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
