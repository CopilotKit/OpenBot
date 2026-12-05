import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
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
 * name, its page, and Message there. Now pressing the Bot itself opens home's message box with the
 * Bot in it for good (`/?bot=`), and opens the Bot in the panel, the only one open, with its New
 * conversation row first under it and selected, as a conversation's row is while it is open.
 * Pressing the open Bot again closes it; its page is the gear on its row.
 *
 * Rendered in a real browser, because what was wrong is what a person sees and clicks. The strip,
 * the panel and the shell are the app's own, with the app's stylesheet
 * (bots-panel-start-conversation.fixture.tsx); only OpenBot's API is the routes below.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/bots-panel-start-conversation.test.tsx
 *
 * Chromium by default; `OPENBOT_APP_ENGINES` selects Chromium, WebKit or both.
 * With OPENBOT_APP_SHOTS=<dir> it saves the panel, light and dark, in a desktop window with Chief of
 * Staff pressed and a narrow one, as bots-panel-<engine>-<width>-<theme>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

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
});

/** The app opened on the Bots page, its panel beside it; in a narrow window, the sheet opened. */
async function open(
  browser: Browser,
  {
    theme = "light",
    width = 1000,
  }: { theme?: "light" | "dark"; width?: number } = {},
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width, height: width < 768 ? 820 : 640 },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    const at = url.pathname;
    if (at === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/shell.js"></script></body></html>`,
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

/** A Bot's own link in its row: not its gear, "<Bot> settings". */
function botLink(page: Page, name: string): Locator {
  return botItem(page, name).getByRole("link", {
    name: new RegExp(`^${name}(?!.* settings$)`),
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
  test("pressing a Bot opens home's box for it and opens it, New conversation selected as a conversation is; pressing it again closes it", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        const chief = botItem(page, "Chief of Staff");
        await botLink(page, "Chief of Staff").click();
        await page.locator('[data-page="/"]').waitFor();
        expect({ engine, ...(await where(page)) }).toEqual({
          engine,
          page: "/",
          agent: "chief-of-staff",
        });
        await chief.getByText("Weekly priorities").waitFor();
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
        const [rowBox, conversationBox] = await Promise.all([
          fresh.boundingBox(),
          chief.locator('[data-slot="bot-conversation-row"]').boundingBox(),
        ]);
        expect({
          engine,
          sameLeft: rowBox?.x === conversationBox?.x,
          sameWidth: rowBox?.width === conversationBox?.width,
        }).toEqual({ engine, sameLeft: true, sameWidth: true });
        expect({
          engine,
          selected: await fresh.getAttribute("data-status"),
        }).toEqual({ engine, selected: "active" });

        // Selected as a conversation's row is while it is open: the same fill and the same words' colour.
        const look = (row: Locator) =>
          row.evaluate((element) => {
            const style = getComputedStyle(element);
            return { fill: style.backgroundColor, words: style.color };
          });
        const freshLook = await look(fresh);
        const conversation = chief.locator(
          '[data-slot="bot-conversation-row"]',
        );
        await conversation.click();
        await page.locator('[data-page="/channel/c-1"]').waitFor();
        await page.mouse.move(900, 600);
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
        const caret = chief.getByRole("button", {
          name: "Hide Chief of Staff's conversations",
        });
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
        // The caret's hover, too.
        await gear.hover();
        const hovered = await gear.evaluate(
          (link) => getComputedStyle(link).backgroundColor,
        );
        await caret.hover();
        expect({
          engine,
          sameHover:
            hovered ===
            (await caret.evaluate(
              (button) => getComputedStyle(button).backgroundColor,
            )),
        }).toEqual({ engine, sameHover: true });

        await gear.click();
        await page.locator('[data-page="/bots/chief-of-staff"]').waitFor();
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("every Bot has its caret in one column: light while closed, the open caret's colour on hover, and pressing it opens the Bot", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser);
      try {
        await botLink(page, "Chief of Staff").click();
        await botItem(page, "Chief of Staff")
          .getByRole("button", { name: "Hide Chief of Staff's conversations" })
          .waitFor();
        const caret = (name: string) =>
          botItem(page, name).locator('[data-slot="bot-caret"]');
        const colour = (name: string) =>
          caret(name).evaluate((element) => getComputedStyle(element).color);
        const boxes = await Promise.all(
          ["Chief of Staff", "General Assistant", "Knowledge"].map((name) =>
            caret(name).boundingBox(),
          ),
        );
        expect({
          engine,
          lefts: boxes.map((box) => box?.x),
          widths: boxes.map((box) => box?.width),
        }).toEqual({
          engine,
          lefts: Array(3).fill(boxes[0]?.x),
          widths: Array(3).fill(boxes[0]?.width),
        });
        await page.mouse.move(900, 600);
        const open = await colour("Chief of Staff");
        const closed = await colour("General Assistant");
        await botLink(page, "General Assistant").hover();
        // Read once its colour has finished changing (`transition-colors`).
        let hovered = await colour("General Assistant");
        for (let tries = 0; hovered !== open && tries < 20; tries++) {
          await page.waitForTimeout(50);
          hovered = await colour("General Assistant");
        }
        expect({ engine, light: closed !== open, hovered }).toEqual({
          engine,
          light: true,
          hovered: open,
        });

        // A closed caret is no button of its own: pressing it presses the Bot, which opens it.
        await caret("General Assistant").click({ force: true });
        await page
          .locator('[data-page="/"][data-agent="general-assistant"]')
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

  /* #2936's + did what pressing the Bot does now; no Bot's row has one. */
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
        const line = await chief
          .locator('[data-slot="bot-row"] + div')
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
        expect({
          engine,
          agent: (await where(page)).agent,
          linksInSentence: await general.locator("p a").count(),
          // The gear went with it.
          gears: await panel(page)
            .getByRole("link", { name: / settings$/ })
            .evaluateAll((links) =>
              links.map((link) => link.getAttribute("aria-label")),
            ),
        }).toEqual({
          engine,
          agent: "general-assistant",
          linksInSentence: 0,
          gears: ["General Assistant settings"],
        });
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  test("in a narrow window, pressing a Bot closes the sidebar over home's box for it", async () => {
    for (const [engine, browser] of engines) {
      const page = await open(browser, { width: 400 });
      try {
        await botLink(page, "Knowledge").click();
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
