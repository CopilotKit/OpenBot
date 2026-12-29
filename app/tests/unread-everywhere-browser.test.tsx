import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Locator, Page, WebSocketRoute } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { bundle, packageDir } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import {
  deferred,
  engines,
  HeldServer,
  ORGANIZATION,
  ORIGIN,
  shoot,
  shots,
  style,
  THEMES,
  type Theme,
} from "./press-at-once.harness";
import { test } from "./renderer-crash";

/**
 * A conversation is unread in every list that shows it, or in none, and so is its Bot.
 *
 * REPORTED FROM DOGFOODING (OpenBot Desktop 1.2.24, macOS): in the Bots panel the Chief of Staff's
 * row was bold, with the Bots entry's badge on it, while the one conversation listed under it was
 * not, and opening that conversation never took the bold away. A Bot's row was bold for anything
 * waiting on the person (a task to review, what its check-ins found), which opening a conversation
 * does not answer; and its unread count was the server's, read again only on the server's hints, so
 * a new answer did not bold the Bot or the Bots entry either, and a conversation in a search held
 * what it said when it was searched.
 *
 * Unread now has one source, the conversation's own row (lib/channels/unread.ts), and a Bot is bold
 * exactly while one of its conversations is, as Slack bolds a channel while it has unread messages
 * and counts what needs you apart (https://slack.com/help/articles/360025446073). In a real browser,
 * the real Conversations and Bots panels and the strip's Bots entry side by side, kept live by the
 * app's own socket hook, with the server held: a new answer heard on the socket bolds the
 * conversation in every list, its Bot and the Bots entry before any list is read again, and opening
 * it from one list clears every one of them before the server has answered the mark.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/unread-everywhere-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each moment is saved as unread-<test>-<moment>-<engine>-<theme>.png, in light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

/** Light alone proves the behaviour; the screenshots are taken in both schemes. */
const themes: readonly Theme[] = shots ? THEMES : ["light"];

const BASE = Date.UTC(2026, 11, 16, 9);
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();

type Bot = { id: string; name: string };
type Waiting = {
  questions?: number;
  items?: number;
  tasks?: { needsInput: number; ready: number; failed: number };
};

type Row = {
  id: string;
  name: string;
  botIds: string[];
  threadId: string;
  active: boolean;
  lastMessageAt: string | null;
  summary: string | null;
  opening: string | null;
  lastMessage: string | null;
  lastMessageBotId: string | null;
  createdAt: string;
  pinned: boolean;
  lastReadAt: string | null;
  canRename: boolean;
  task: boolean;
  work: never[];
};

/** A conversation with one Bot, its last answer read. */
function conversation(id: string, bot: Bot, summary: string, minutes: number) {
  return {
    id,
    name: bot.name,
    botIds: [bot.id],
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: at(minutes),
    summary,
    opening: null,
    lastMessage: `${summary}, done.`,
    lastMessageBotId: bot.id,
    createdAt: at(minutes - 5),
    pinned: false,
    lastReadAt: at(minutes),
    canRename: true,
    task: false,
    work: [],
  } satisfies Row;
}

const unseen = (row: Row) =>
  row.lastMessageBotId !== null &&
  row.lastMessageAt !== null &&
  (row.lastReadAt === null || row.lastMessageAt > row.lastReadAt);

/**
 * The server, as the lists reach it: the conversations it holds, each Bot's attention counted from
 * them by the server's own rule (a Bot's unread is its conversations with a Bot's message the person
 * has not read), and a mark that reads a conversation.
 */
class Server extends HeldServer {
  constructor(
    readonly bots: Bot[],
    public rows: Row[],
    readonly waiting: Record<string, Waiting>,
  ) {
    super();
  }

  write(method: string, url: URL) {
    const read = url.pathname.match(
      /\/conversations\/([^/]+)\/mark-read$/,
    )?.[1];
    if (method !== "POST" || !read) return undefined;
    this.rows = this.rows.map((row) =>
      row.id === read
        ? { ...row, lastReadAt: row.lastMessageAt ?? row.lastReadAt }
        : row,
    );
    return new Response(null, { status: 204 });
  }

  read(url: URL) {
    const path = url.pathname;
    if (path === `${ORGANIZATION}/conversations`) {
      const bot = url.searchParams.get("botId");
      const words = url.searchParams.get("q")?.toLowerCase();
      return Response.json({
        conversations: this.rows
          .filter((row) => !bot || row.botIds.includes(bot))
          .filter((row) => !words || row.summary?.toLowerCase().includes(words))
          .sort((a, b) =>
            (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? ""),
          ),
        nextCursor: null,
      });
    }
    if (path === `${ORGANIZATION}/bots`)
      return Response.json({
        bots: this.bots.map((bot, index) => ({
          ...bot,
          title: "",
          roleDescription: "",
          avatarSeed: bot.name,
          lastConversationAt: at(-index),
        })),
        nextCursor: null,
      });
    if (path === `${ORGANIZATION}/people/me/bot-attention`)
      return Response.json({
        attention: this.bots.map((bot) => ({
          botId: bot.id,
          name: bot.name,
          questions: this.waiting[bot.id]?.questions ?? 0,
          approvals: 0,
          handoffs: 0,
          unread: this.rows.filter(
            (row) => row.botIds.includes(bot.id) && unseen(row),
          ).length,
          paused: false,
          notify: "all",
          items: this.waiting[bot.id]?.items ?? 0,
          tasks: this.waiting[bot.id]?.tasks ?? {
            needsInput: 0,
            ready: 0,
            failed: 0,
          },
          waitingIn: null,
        })),
        lastPingId: null,
        nextCursor: null,
      });
    if (path === `${ORGANIZATION}/tasks`)
      return Response.json({ tasks: [], nextCursor: null });
    return undefined;
  }

  /** A Bot answers in a conversation: what the server holds, and what it says on the socket. */
  botSays(id: string) {
    const row = this.rows.find((each) => each.id === id);
    if (!row) throw new Error(`no conversation ${id}`);
    const said = {
      ...row,
      lastMessageAt: at(30),
      lastMessage: "Here is what changed overnight.",
      lastMessageBotId: row.botIds[0] ?? null,
    };
    this.rows = this.rows.map((each) => (each.id === id ? said : each));
    return {
      channelId: id,
      organizationId: "default",
      lastMessage: said.lastMessage,
      lastMessageAt: said.lastMessageAt,
      lastMessageAgentId: said.lastMessageBotId,
    };
  }
}

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("unread-everywhere.fixture.tsx");
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Open = { page: Page; socket: () => Promise<WebSocketRoute> };

/** The lists side by side, answered by `server`, once `ready` is drawn and the socket is open. */
async function open(
  engine: string,
  server: Server,
  theme: Theme,
  ready: string,
): Promise<Open> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1180, height: 640 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  atTestEnd(async () => {
    server.releaseAll();
    await page.close().catch(() => undefined);
  });
  page.on("pageerror", (error) => console.error(error));
  let latest: WebSocketRoute | undefined;
  let opened: (socket: WebSocketRoute) => void = () => {};
  const first = new Promise<WebSocketRoute>((resolve) => {
    opened = resolve;
  });
  await page.routeWebSocket(/conversation-events/, (socket) => {
    // The newest the app opened: an effect that ran again closed the one before.
    latest = socket;
    opened(socket);
  });
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, url.pathname.split("/").pop() ?? "");
    if (url.pathname.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (url.pathname.startsWith("/api/")) {
      const response = await server.answer(
        request.method(),
        url,
        request.postData(),
      );
      return (
        response
          ? route.fulfill({
              status: response.status,
              contentType: "application/json",
              body: response.status === 204 ? "" : await response.text(),
            })
          : route.fulfill({ status: 404, json: { detail: "Not found." } })
      ).catch(() => undefined);
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?theme=${theme}`);
  await page.getByText(ready).first().waitFor();
  await first;
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return {
    page,
    socket: async () => {
      await first;
      if (!latest) throw new Error("No socket to speak on.");
      return latest;
    },
  };
}

/** A panel by its heading: the Conversations panel (Chats) or the Bots panel. */
const panel = (page: Page, name: "Conversations" | "Bots") =>
  page
    .locator("[data-slot=section-panel]")
    .filter({ has: page.getByRole("heading", { level: 2, name }) });

const link = (id: string) => `a[href="/channel/${id}"]`;
/** The conversation's row in Chats, or in its search's results while it is searched. */
const inChats = (page: Page, id: string) =>
  panel(page, "Conversations").locator(link(id));
/** The conversation's row under its open Bot in the Bots panel. */
const underItsBot = (page: Page, id: string) =>
  panel(page, "Bots").locator(`[data-slot=bot-conversations] ${link(id)}`);
/** A Bot's own row in the Bots panel. */
const botRow = (page: Page, name: string) =>
  panel(page, "Bots").locator("[data-slot=bot-row]").filter({ hasText: name });

/** Whether a row says it is unread: what its bold title and orb draw. */
const unread = (row: Locator) =>
  row.evaluate((element) => element.hasAttribute("data-unread"));
/** A Bot's orb: `waiting` is the bolded rim an unread conversation's orb wears. */
const orb = (page: Page, name: string) =>
  botRow(page, name).locator(".bot-orb").getAttribute("data-state");

const CHIEF: Bot = { id: "chief", name: "Chief of Staff" };
const RESEARCH: Bot = { id: "research", name: "Research" };

describe.skipIf(!asked)(
  "a conversation is unread in every list that shows it, and so is its Bot",
  () => {
    for (const engine of engines)
      for (const theme of themes) {
        test(`a Bot with things waiting is not bold; a new answer bolds the conversation, the row under its Bot and the Bot; opening it from Chats clears all of them before the server answers, in ${engine}, ${theme}`, async () => {
          // Sam's: the Chief of Staff with a task to review and what its check-ins found, its one
          // conversation read.
          const server = new Server(
            [CHIEF, RESEARCH],
            [
              conversation("brief", CHIEF, "Morning brief", 10),
              conversation("notes", RESEARCH, "Vendor notes", 5),
            ],
            {
              chief: {
                items: 7,
                tasks: { needsInput: 0, ready: 1, failed: 0 },
              },
            },
          );
          const { page, socket } = await open(
            engine,
            server,
            theme,
            "Morning brief",
          );
          await botRow(page, CHIEF.name).getByRole("button").first().click();
          await underItsBot(page, "brief").waitFor();
          await style(page);
          // Each moment is saved before it is asserted, so a run on the old code shows it too.
          await shoot(page, `unread-bot-before-${engine}-${theme}`);

          // Nothing is unread, so nothing is bold: what waits on the person is a count of its own.
          await expectSettled(() => orb(page, CHIEF.name)).toBe("idle");
          await expectSettled(() => unread(botRow(page, CHIEF.name))).toBe(
            false,
          );
          await expectSettled(() =>
            botRow(page, CHIEF.name)
              .locator("[data-slot=bot-needs-you]")
              .innerText(),
          ).toBe("1");
          await expectSettled(() => unread(inChats(page, "brief"))).toBe(false);
          await expectSettled(() => unread(underItsBot(page, "brief"))).toBe(
            false,
          );

          // A new answer, heard on the socket while every read is held.
          server.reads = deferred();
          (await socket()).send(JSON.stringify(server.botSays("brief")));
          await shoot(page, `unread-bot-answered-${engine}-${theme}`);
          await expectSettled(() => orb(page, CHIEF.name)).toBe("waiting");
          await expectSettled(() => unread(botRow(page, CHIEF.name))).toBe(
            true,
          );
          await expectSettled(() => unread(inChats(page, "brief"))).toBe(true);
          await expectSettled(() => unread(underItsBot(page, "brief"))).toBe(
            true,
          );
          // Research has nothing new.
          await expectSettled(() => orb(page, RESEARCH.name)).toBe("idle");

          // Opened from Chats, with the mark held at the server.
          server.writes = deferred();
          await inChats(page, "brief").click();
          await page.getByText("Opened brief").waitFor();
          await shoot(page, `unread-bot-opening-${engine}-${theme}`);
          await expectSettled(() => unread(botRow(page, CHIEF.name))).toBe(
            false,
          );
          await expectSettled(() => orb(page, CHIEF.name)).toBe("idle");
          await expectSettled(() => unread(underItsBot(page, "brief"))).toBe(
            false,
          );
          await expectSettled(() => unread(inChats(page, "brief"))).toBe(false);
          // What waits on the person is not answered by reading.
          await expectSettled(() =>
            botRow(page, CHIEF.name)
              .locator("[data-slot=bot-needs-you]")
              .innerText(),
          ).toBe("1");
          expect(server.written).toContain(
            `POST ${ORGANIZATION}/conversations/brief/mark-read`,
          );

          // The server answers and is read again; leaving the conversation keeps it read.
          server.releaseAll();
          await page.evaluate(() => window.goHome?.());
          await page.getByText("Nothing open").waitFor();
          await expectSettled(() => unread(inChats(page, "brief"))).toBe(false);
          await expectSettled(() => unread(underItsBot(page, "brief"))).toBe(
            false,
          );
          await expectSettled(() => orb(page, CHIEF.name)).toBe("idle");
          await shoot(page, `unread-bot-opened-${engine}-${theme}`);
        }, 60_000);

        test(`a new answer lights the Bots entry and bolds a searched conversation; opening it from under its Bot clears the entry, the search and Chats, in ${engine}, ${theme}`, async () => {
          const server = new Server(
            [RESEARCH, CHIEF],
            [
              conversation("notes", RESEARCH, "Vendor notes", 10),
              conversation("brief", CHIEF, "Morning brief", 5),
            ],
            {},
          );
          const { page, socket } = await open(
            engine,
            server,
            theme,
            "Vendor notes",
          );
          const entry = page.getByRole("img", { name: "Unread messages" });
          await botRow(page, RESEARCH.name).getByRole("button").first().click();
          await underItsBot(page, "notes").waitFor();
          // Searched in Chats: its results are a list of their own.
          await page.getByLabel("Search conversations").fill("vendor");
          await page.getByText("Morning brief").first().waitFor({
            state: "detached",
          });
          await style(page);
          await shoot(page, `unread-search-before-${engine}-${theme}`);
          await expectSettled(() => entry.count()).toBe(0);
          await expectSettled(() => unread(inChats(page, "notes"))).toBe(false);

          // A new answer, heard on the socket while every read is held.
          server.reads = deferred();
          (await socket()).send(JSON.stringify(server.botSays("notes")));
          await shoot(page, `unread-search-answered-${engine}-${theme}`);
          await expectSettled(() => entry.count()).toBe(1);
          await expectSettled(() => orb(page, RESEARCH.name)).toBe("waiting");
          await expectSettled(() => unread(inChats(page, "notes"))).toBe(true);
          await expectSettled(() => unread(underItsBot(page, "notes"))).toBe(
            true,
          );

          // Opened from under its Bot, with the mark held at the server.
          server.writes = deferred();
          await underItsBot(page, "notes").click();
          await page.getByText("Opened notes").waitFor();
          await shoot(page, `unread-search-opening-${engine}-${theme}`);
          await expectSettled(() => entry.count()).toBe(0);
          await expectSettled(() => orb(page, RESEARCH.name)).toBe("idle");
          await expectSettled(() => unread(inChats(page, "notes"))).toBe(false);

          // The server answers; the search cleared and the conversation left, Chats has it read.
          server.releaseAll();
          await page.getByLabel("Search conversations").fill("");
          await page.evaluate(() => window.goHome?.());
          await page.getByText("Nothing open").waitFor();
          await inChats(page, "brief").waitFor();
          await expectSettled(() => unread(inChats(page, "notes"))).toBe(false);
          await expectSettled(() => unread(underItsBot(page, "notes"))).toBe(
            false,
          );
          await expectSettled(() => entry.count()).toBe(0);
          await expectSettled(() => orb(page, RESEARCH.name)).toBe("idle");
          await shoot(page, `unread-search-opened-${engine}-${theme}`);
        }, 60_000);
      }
  },
);
