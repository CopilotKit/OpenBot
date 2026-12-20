import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { personBody } from "./accounts-api";
import { answerBotAttention, answerBotsList } from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { CONVERSATIONS_PATH, conversationPage } from "./conversations-api";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { pathOf } from "./schedules-api";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Bots on the strip opens the Bots page, as every other section on the strip opens its own.
 *
 * REPORTED FROM DOGFOODING (v1.2.13, Chrome): clicking Bots on the strip never reached the Bots page
 * (/bots), the one place that says which Bots are yours, which are shared with you and which come
 * with OpenBot. It opened the Bots panel beside the strip and left the page and the address alone,
 * and pressed again it closed the panel. Routines, Memory, Skills, Artifacts and Apps each open their
 * page. A Bot's page had lost its way back to /bots in 1.2.12, so the page was found only by typing
 * its address.
 *
 * Bots now goes to the Bots page and shows the Bots panel beside it, as Claude's Projects and
 * ChatGPT's GPTs open their full page while the sidebar keeps the short list. In a narrow window,
 * where the strip and the panel are a sheet over the page, it goes to the page and the sheet closes,
 * as any page the sheet opens does; opened again, the sheet shows the Bots panel.
 *
 * Drawn in a real browser, in the app's real frame with its real strip, panels and roster, because
 * what a press on the strip reaches is what is at stake: the address, the page's sections, and the
 * panel or sheet beside it. Chromium and WebKit, a desktop window's width and a phone's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bots-rail-page-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as bots-rail-<step>-<engine>-<width>.png.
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
const ORGANIZATION = "/api/v2/organizations/default";

/** A desktop window, where the panel sits beside the page; and a phone, where it is a sheet. */
const WIDE = 1280;
const NARROW = 390;

const BOT = {
  ...getGetBotResponseMock().bot,
  canManage: true,
  hidden: false,
  pinned: false,
  assignedToMe: false,
  packageBotId: null,
  visibility: "private" as const,
};
/** The person's own Bot. */
const MINE = {
  ...BOT,
  id: "research",
  name: "Research Bot",
  mine: true,
  systemOwned: false,
};
/** A Bot a teammate shared with the person: what only the Bots page sets apart. */
const SHARED = {
  ...BOT,
  id: "finance",
  name: "Finance Bot",
  mine: false,
  canManage: false,
  systemOwned: false,
  visibility: "organization" as const,
};
const BOTS = [MINE, SHARED];

/** The Bots the server has, oldest first, as it lists them. A test that makes one adds it here. */
let bots: unknown[] = BOTS;
/**
 * Whether the server offers the Bots search over conversations' own words (`conversationSearchWords`),
 * and the conversations it then finds for "invoice" and "finance".
 */
let conversationSearchWords = false;
const FOUND = [
  {
    id: "q3",
    name: "Finance Bot",
    agentIds: ["finance"],
    threadId: "q3",
    active: true,
    summary: "Q3 hardware refresh",
    opening: "Compare the three supplier quotes I forwarded",
    lastMessage:
      "Northwind is cheapest on paper, but once freight and the card surcharge are added the Acme invoice for the Q3 hardware refresh comes in lower overall, so I'd go with Acme.",
    lastMessageAt: "2026-12-08T16:20:00.000Z",
    lastMessageAgentId: "finance",
    createdAt: "2026-12-08T15:00:00.000Z",
    pinned: false,
    lastReadAt: "2026-12-08T16:20:00.000Z",
  },
  {
    id: "vendors",
    name: "Research Bot, Finance Bot",
    agentIds: ["research", "finance"],
    threadId: "vendors",
    active: true,
    summary: "Vendor shortlist",
    opening: "Who should we ask for quotes?",
    lastMessage: "Northwind sent a corrected invoice this morning.",
    lastMessageAt: "2026-12-07T09:00:00.000Z",
    lastMessageAgentId: "research",
    createdAt: "2026-12-07T08:00:00.000Z",
    pinned: false,
    lastReadAt: "2026-12-07T09:00:00.000Z",
  },
];
/** How long the server takes over the Bots list once a Bot is made; nothing until then. */
let listDelayMs = 0;
/** The Bots lists the server is still taking its time over, to wait on rather than on the clock. */
const heldLists: Promise<unknown>[] = [];

/** The API's answer to one request, as the routes of a real server would give it. */
async function answer(
  url: string,
  method: string,
  body?: string | null,
): Promise<{ status: number; body: string } | undefined> {
  const path = pathOf(url);
  const json = (value: unknown, status = 200) => ({
    status,
    body: JSON.stringify(value),
  });
  if (path === `${ORGANIZATION}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      // Bots run here, so New Bot makes one from its name alone.
      builtInBots: true,
      ...(conversationSearchWords ? { conversationSearchWords } : {}),
    });
  if (method === "GET" && path === CONVERSATIONS_PATH) {
    const query = new URL(url).searchParams;
    if (query.has("q"))
      return json(
        conversationPage(
          conversationSearchWords &&
            query.get("match") === "words" &&
            ["invoice", "finance"].includes(query.get("q") ?? "")
            ? FOUND
            : [],
        ),
      );
  }
  // createBot: the Bot as the server answers it, made last, so it is on the list from now on.
  if (method === "POST" && path === `${ORGANIZATION}/bots`) {
    const { name } = JSON.parse(body ?? "{}") as { name: string };
    const made = {
      ...MINE,
      id: name.toLowerCase().replaceAll(" ", "-"),
      name,
      // As the server answers a Bot just made: made now, and no conversation yet.
      createdAt: new Date().toISOString(),
      lastConversationAt: null,
    };
    bots = [...bots, made];
    return json({ bot: made }, 201);
  }
  if (method === "GET" && path === `${ORGANIZATION}/bots` && listDelayMs) {
    const held = new Promise((resolve) => setTimeout(resolve, listDelayMs));
    heldLists.push(held);
    await held;
  }
  if (path === `${ORGANIZATION}/people/me`)
    return json({
      person: personBody({
        id: "dana",
        name: "Dana Reyes",
        email: "dana.reyes@northwind.example",
        role: "user",
      }),
      openbotVersion: "v1.2.13",
    });
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (method === "GET" && path === CONVERSATIONS_PATH)
    return json(conversationPage([]));
  const served =
    answerBotsList(url, { method }, { visible: bots }) ??
    answerBotAttention(url, { method }, { bots: [] });
  return served
    ? { status: served.status, body: await served.text() }
    : undefined;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bots-rail-page.fixture.tsx")],
    target: "browser",
    // New Bot's model list reaches the brand marks, read with Vite's `import.meta.glob`.
    plugins: [marksPlugin],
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

/** Every class the page draws with, styled by one stylesheet built from them. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await still(page);
}

async function open(path: string, engine: string, width: number) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = route.request().url();
    const path = new URL(url).pathname;
    if (path === "/fixture.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      const served = await answer(
        url,
        route.request().method(),
        route.request().postData(),
      );
      return served
        ? route.fulfill({
            status: served.status,
            contentType: "application/json",
            body: served.body,
          })
        : route.fulfill({ status: 404, json: { detail: "Not found." } });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  /*
   * Styled once the page has drawn: a panel folded away is hidden by the stylesheet, not taken out
   * of the page, so without it a folded panel still reads as shown.
   */
  await page.locator("main").getByRole("heading", { level: 1 }).waitFor();
  await style(page);
  return page;
}

/** A section on the strip, by the name written under its icon, a link or a button alike. */
function stripSection(scope: Page | Locator, name: string): Locator {
  return scope
    .getByRole("navigation", { name: "Sections" })
    .locator('[data-slot="strip-label"]')
    .getByText(name, { exact: true });
}

/** The Bots panel's own heading, beside the strip or in the sheet. */
function botsPanel(scope: Page | Locator): Locator {
  return scope
    .locator('[data-slot="section-panel"]')
    .getByRole("heading", { level: 2, name: "Bots", exact: true });
}

/** The Bots page's sections, as its roster draws them. */
function botsPageSection(page: Page, title: string): Locator {
  return page
    .locator("main")
    .getByRole("heading", { name: title, exact: true });
}

async function shot(page: Page, step: string, engine: string, width: number) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await page.screenshot({
    path: join(shots, `bots-rail-${step}-${engine}-${width}.png`),
  });
}

describe.skipIf(!asked)("Bots on the strip", () => {
  for (const engine of engines) {
    for (const from of ["/", "/routines", "/bots/research"]) {
      test(`goes from ${from} to the Bots page, with the Bots panel beside it, in ${engine} at ${WIDE}px`, async () => {
        const page = await open(from, engine, WIDE);
        try {
          await stripSection(page, "Bots").waitFor();
          await shot(
            page,
            `wide-before-${from.replaceAll("/", "_")}`,
            engine,
            WIDE,
          );
          await stripSection(page, "Bots").click();
          await shot(
            page,
            `wide-pressed-${from.replaceAll("/", "_")}`,
            engine,
            WIDE,
          );
          await page.waitForURL(`${ORIGIN}/bots`);
          // What only the Bots page says: whose each Bot is.
          await botsPageSection(page, "Yours").waitFor();
          await botsPageSection(page, "Shared with you").waitFor();
          await expectSettled(() =>
            page.getByText("Finance Bot", { exact: true }).count(),
          ).toBeGreaterThan(0);
          // The quick list beside it.
          await botsPanel(page).waitFor();
          await expectSettled(() => botsPanel(page).isVisible()).toBe(true);
          // Bots is the open section and the current page, as Routines is on its own page.
          const bots = page
            .getByRole("navigation", { name: "Sections" })
            .getByRole("link", { name: /^Bots/ });
          await expectSettled(() => bots.getAttribute("aria-current")).toBe(
            "page",
          );
          await shot(
            page,
            `wide-after-${from.replaceAll("/", "_")}`,
            engine,
            WIDE,
          );
          // And on to Routines: its page, with the panel folded away, as before.
          await stripSection(page, "Routines").click();
          await page.waitForURL(`${ORIGIN}/routines`);
          await botsPanel(page).waitFor({ state: "hidden" });
          await expectSettled(() =>
            page
              .getByRole("navigation", { name: "Sections" })
              .getByRole("link", { name: "Routines" })
              .getAttribute("aria-current"),
          ).toBe("page");
        } finally {
          await page.close();
        }
      }, 30_000);
    }

    test(`on the Bots page, Bots again folds the panel and shows it again, staying on the page, in ${engine} at ${WIDE}px`, async () => {
      const page = await open("/bots", engine, WIDE);
      try {
        await botsPageSection(page, "Shared with you").waitFor();
        await botsPanel(page).waitFor();
        await stripSection(page, "Bots").click();
        await botsPanel(page).waitFor({ state: "hidden" });
        expect(new URL(page.url()).pathname).toBe("/bots");
        await stripSection(page, "Bots").click();
        await botsPanel(page).waitFor();
        expect(new URL(page.url()).pathname).toBe("/bots");
      } finally {
        await page.close();
      }
    }, 30_000);

    /*
     * REPORTED FROM DOGFOODING: a Bot just made should be at the top of the Bots list. Read oldest
     * first, it sat at the foot of Yours, and past the first page once Yours was long. Made from New
     * Bot, the app goes to the new Bot's page; back on the Bots page it heads Yours at once, while
     * the list read again is still on its way (held here), with no reload.
     */
    test(`a Bot made from New Bot heads Yours on the way back to the Bots page, in ${engine} at ${WIDE}px`, async () => {
      const older = { ...MINE, id: "notes", name: "Notes Bot" };
      bots = [older, MINE, SHARED];
      const page = await open("/bots", engine, WIDE);
      try {
        const yours = page
          .locator("main section")
          .filter({
            has: page.getByRole("heading", { name: "Yours", exact: true }),
          })
          .locator('[data-slot="item-title"]');
        await botsPageSection(page, "Yours").waitFor();
        // Newest first: Research Bot was made after Notes Bot.
        await expectSettled(() => yours.allTextContents()).toEqual([
          "Research Bot",
          "Notes Bot",
        ]);
        await shot(page, "newest-before", engine, WIDE);

        await page
          .locator("main")
          .getByText("New Bot", { exact: true })
          .click();
        const sheet = page.getByRole("dialog");
        await sheet.getByLabel("Name", { exact: true }).fill("Expense Review");
        // Styled for the sheet's own classes, which the page had none of before it opened.
        await style(page);
        await shot(page, "newest-sheet", engine, WIDE);
        listDelayMs = 4_000;
        await sheet.getByRole("button", { name: "Create Bot" }).click();
        await page.waitForURL(`${ORIGIN}/bots/expense-review`);

        await stripSection(page, "Bots").click();
        await page.waitForURL(`${ORIGIN}/bots`);
        // On top at once, well before the list the server is still answering.
        await page.waitForFunction(
          () =>
            [...document.querySelectorAll("main section")]
              .find((section) =>
                [...section.querySelectorAll("h2")].some(
                  (heading) => heading.textContent === "Yours",
                ),
              )
              ?.querySelector('[data-slot="item-title"]')?.textContent ===
            "Expense Review",
          undefined,
        );
        await shot(page, "newest-after", engine, WIDE);
        // Only then did the server answer the lists it was holding.
        expect(heldLists.length).toBeGreaterThan(0);
        // And still there once the server has answered, once only.
        listDelayMs = 0;
        await Promise.all(heldLists);
        // The answers drawn: a frame for the browser to take them in, then the page still.
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(resolve)),
        );
        await still(page);
        await expectSettled(() => yours.allTextContents()).toEqual([
          "Expense Review",
          "Research Bot",
          "Notes Bot",
        ]);
      } finally {
        listDelayMs = 0;
        heldLists.length = 0;
        bots = BOTS;
        await page.close();
      }
    }, 30_000);

    /*
     * REPORTED FROM DOGFOODING (Atai, 14 Dec 2026): "newly created bots still show up at the bottom
     * not the top of the sidebar". The 8 Dec fix put a Bot just made at the top of the Bots page's
     * Yours, but the sidebar's Bots panel ordered Bots by their newest conversation alone, and a Bot
     * just made has none, so it went last. Now a Bot's time is the latest of when it was made and its
     * newest conversation, pinned Bots first: made from New Bot, it heads the panel, and after a
     * reload it heads it still, as ChatGPT's GPTs and Gemini's Gems list the newest first.
     */
    test(`a Bot made from New Bot heads the sidebar's Bots, and still does after a reload, in ${engine} at ${WIDE}px`, async () => {
      const talked = (at: string) => ({ lastConversationAt: at });
      const pinned = {
        ...MINE,
        id: "chief",
        name: "Chief of Staff",
        pinned: true,
        createdAt: "2026-09-01T09:00:00.000Z",
        lastConversationAt: null,
      };
      const older = {
        ...MINE,
        id: "notes",
        name: "Notes Bot",
        createdAt: "2026-11-01T09:00:00.000Z",
        ...talked("2026-12-10T09:00:00.000Z"),
      };
      bots = [
        pinned,
        older,
        {
          ...MINE,
          createdAt: "2026-12-01T09:00:00.000Z",
          ...talked("2026-12-12T09:00:00.000Z"),
        },
        { ...SHARED, createdAt: "2026-10-01T09:00:00.000Z" },
      ];
      const page = await open("/bots", engine, WIDE);
      try {
        const panel = page.locator('[data-slot="section-panel"]').filter({
          has: page.getByRole("heading", {
            level: 2,
            name: "Bots",
            exact: true,
          }),
        });
        // Each Bot's own button in the panel, which opens its conversations (aria-expanded).
        const rows = panel.locator(
          '[data-slot="bot-row"] button[aria-expanded]',
        );
        await botsPanel(page).waitFor();
        await expectSettled(() => rows.allTextContents()).toEqual([
          "Chief of Staff",
          "Research Bot",
          "Notes Bot",
          "Finance Bot",
        ]);
        await shot(page, "sidebar-new-before", engine, WIDE);

        await page
          .locator("main")
          .getByText("New Bot", { exact: true })
          .click();
        const sheet = page.getByRole("dialog");
        await sheet.getByLabel("Name", { exact: true }).fill("Expense Review");
        // Styled for the sheet's own classes, which the page had none of before it opened.
        await style(page);
        await sheet.getByRole("button", { name: "Create Bot" }).click();
        await page.waitForURL(`${ORIGIN}/bots/expense-review`);
        await stripSection(page, "Bots").click();
        await page.waitForURL(`${ORIGIN}/bots`);
        await style(page);
        // Under the pinned Bot, above every Bot made or talked to before it.
        await expectSettled(() => rows.allTextContents()).toEqual([
          "Chief of Staff",
          "Expense Review",
          "Research Bot",
          "Notes Bot",
          "Finance Bot",
        ]);
        await shot(page, "sidebar-new-made", engine, WIDE);

        await page.reload();
        await botsPanel(page).waitFor();
        await expectSettled(() => rows.allTextContents()).toEqual([
          "Chief of Staff",
          "Expense Review",
          "Research Bot",
          "Notes Bot",
          "Finance Bot",
        ]);
        await style(page);
        await shot(page, "sidebar-new-reloaded", engine, WIDE);
      } finally {
        bots = BOTS;
        await page.close();
      }
    }, 30_000);

    /*
     * THE BOTS SEARCH FINDS CONVERSATIONS TOO (Atai, in dogfooding): the panel's "Search Bots" box
     * and the page's list the Bots that match, then a Conversations group, each conversation named
     * with its Bot and where the search was found in it, opening the conversation. Bots alone where
     * the server doesn't offer it.
     */
    for (const width of [WIDE, NARROW])
      test(`the Bots search lists the conversations that match under the Bots, on the page and in the panel, in ${engine} at ${width}px`, async () => {
        conversationSearchWords = true;
        const page = await open("/bots", engine, width);
        try {
          const main = page.locator("main");
          await botsPageSection(page, "Shared with you").waitFor();
          await shot(page, `search-before-${width}`, engine, width);
          await main
            .getByRole("searchbox", { name: "Search Bots" })
            .fill("finance");
          await botsPageSection(page, "Conversations").waitFor();
          const q3 = main.getByRole("link", { name: /Q3 hardware refresh/ });
          await expectSettled(() => q3.textContent()).toContain(
            "Finance Bot · ",
          );
          await expectSettled(() => q3.getAttribute("href")).toBe(
            "/channel/q3",
          );
          await expectSettled(() =>
            main
              .getByRole("link", { name: /Vendor shortlist/ })
              .getAttribute("href"),
          ).toBe("/group/vendors");
          await style(page);
          await shot(page, `search-page-${width}`, engine, width);
          // Nothing scrolls sideways, and every row is whole in the window.
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth > innerWidth,
            ),
          ).toBe(false);

          // The panel: beside the page on a desktop, in the sheet on a phone.
          if (width === NARROW)
            await page.getByRole("button", { name: "Show sidebar" }).click();
          const panel = page.locator('[data-slot="section-panel"]').filter({
            has: page.getByRole("heading", {
              level: 2,
              name: "Bots",
              exact: true,
            }),
          });
          await panel
            .getByRole("searchbox", { name: "Search Bots" })
            .fill("invoice");
          await panel
            .getByRole("heading", { name: "Conversations", exact: true })
            .waitFor();
          // No Bot is called "invoice", and the panel doesn't say so while conversations match.
          await expectSettled(() =>
            panel.getByText(/No Bots match/).count(),
          ).toBe(0);
          const row = panel.getByRole("link", { name: /Q3 hardware refresh/ });
          await expectSettled(() => row.textContent()).toContain(
            "Acme invoice",
          );
          await expectSettled(() => row.textContent()).toContain("Finance Bot");
          await style(page);
          await shot(page, `search-panel-${width}`, engine, width);
          const box = await row.boundingBox();
          const sheetOrPanel = await panel.boundingBox();
          expect(box && sheetOrPanel).toBeTruthy();
          if (box && sheetOrPanel)
            expect(box.x + box.width).toBeLessThanOrEqual(
              sheetOrPanel.x + sheetOrPanel.width + 0.5,
            );
          await row.click();
          await page.waitForURL(`${ORIGIN}/channel/q3`);
        } finally {
          conversationSearchWords = false;
          await page.close();
        }
      }, 30_000);

    test(`in a narrow window's sheet, goes to the Bots page and closes the sheet, which opens again on the Bots panel, in ${engine} at ${NARROW}px`, async () => {
      const page = await open("/routines", engine, NARROW);
      try {
        await page.getByRole("button", { name: "Show sidebar" }).click();
        const sheet = page.getByRole("dialog");
        await stripSection(sheet, "Bots").waitFor();
        /*
         * Styled again for the sheet, as the search above is: the page's stylesheet holds only the
         * classes drawn when it opened, so the sheet had no `fixed` and sat in the page's flow, its
         * Bots wherever the page above left it and, under CI's load, past the window's foot.
         */
        await style(page);
        await shot(page, "narrow-before", engine, NARROW);
        await stripSection(sheet, "Bots").click();
        await shot(page, "narrow-pressed", engine, NARROW);
        await page.waitForURL(`${ORIGIN}/bots`);
        await sheet.waitFor({ state: "hidden" });
        await botsPageSection(page, "Shared with you").waitFor();
        await shot(page, "narrow-after", engine, NARROW);
        // Opened again, the sheet is on the Bots panel: the quick list is a press away.
        await page.getByRole("button", { name: "Show sidebar" }).click();
        await botsPanel(page.getByRole("dialog")).waitFor();
        await shot(page, "narrow-sheet-again", engine, NARROW);
      } finally {
        await page.close();
      }
    }, 30_000);
  }
});
