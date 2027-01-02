import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page, Route } from "playwright-core";
import { compile } from "tailwindcss";
import { answerBotsList } from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { conversationOf, conversationPage } from "./conversations-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Moving a conversation to another Bot, in a real browser, every way a person does it.
 *
 * Where the leaders put it (searched 8 Dec 2026): ChatGPT's chat menu has Move to project and Claude's
 * has Add to project, which opens a Move chat modal; the chat moves with its history and takes on
 * the project's instructions and files. Here:
 *
 * - the conversation's row in the list: right-click, **Move to…**, pick a Bot, and it moves;
 * - **This conversation** in the Bot's panel: the same;
 * - the card a Bot answers "move this conversation to the Sales Bot" with. THE PERSON MOVES IT,
 *   NEVER THE BOT: the card offers the Bot named and nothing is sent until the person presses
 *   **Move to Sales Bot**, which is their own Move to…;
 * - the same card for a conversation the person named in another one ("move my CEO talks
 *   conversation to the Sales Bot"), which the list's first page doesn't have: its name above the
 *   Bots, its routines counted, and the press moving that conversation by its own id.
 *
 * Every move is updateConversation's botId as the person (PATCH, with an Idempotency-Key), and the
 * card, read again, says where the conversation went. In the app's stylesheet, light and dark, at a
 * laptop's width and a phone's: nothing scrolls sideways and every card is whole inside the window.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/move-conversation-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as move-conversation-<engine>-<theme>-<width>-<step>.png.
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
const CONVERSATION = "c-move";
const ORGANIZATION = "/api/v2/organizations/default";
const CONVERSATION_PATH = `${ORGANIZATION}/conversations/${CONVERSATION}`;
/** A conversation the person named in this one, which the list's first page doesn't have. */
const NAMED = "c-ceo";
const NAMED_PATH = `${ORGANIZATION}/conversations/${NAMED}`;

const BOTS = [
  { id: "inbox", name: "Inbox", avatarSeed: "inbox", title: "Email triage" },
  {
    id: "sales",
    name: "Sales Bot",
    avatarSeed: "sales",
    title: "Pipeline and deals",
  },
  { id: "research", name: "Research Desk", avatarSeed: "research" },
];

/** The vendored marks as data URIs, as Vite's `import.meta.glob` hands them to `@/lib/marks`. */
function marksModule(): string {
  const dir = join(APP, "..", "shared", "marks");
  const marks = Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith(".svg"))
      .map((file) => [
        file.replace(".svg", ""),
        `data:image/svg+xml;base64,${readFileSync(join(dir, file)).toString("base64")}`,
      ]),
  );
  return `const marks = ${JSON.stringify(marks)}; export const markFor = (id) => (id && marks[id]) || null;`;
}

async function bundle(fixture: string): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, fixture)],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "marks" }, () => ({
            contents: marksModule(),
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

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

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
let script = "";

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("move-conversation-layout.fixture.tsx");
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

/** One conversation on the server's side: its one Bot now, and every move it was sent. */
type Held = {
  botId: string;
  moves: { botId: string; key: string | null }[];
  thread: number;
  answered: Map<
    string,
    { botId: string; status: number; type: string; reply: object }
  >;
  refuseNext: boolean;
};

function held(botId: string): Held {
  return {
    botId,
    moves: [],
    thread: 0,
    answered: new Map(),
    refuseNext: false,
  };
}

/**
 * The server's side: the conversation open here, and the one the person named in it, which the
 * list's first page doesn't have.
 */
type Server = Held & { named: Held };

/** A conversation as the server reads it now. */
function channelOf(server: Held, id = CONVERSATION) {
  return {
    id,
    name: BOTS.find((bot) => bot.id === server.botId)?.name ?? "",
    agentIds: [server.botId],
    threadId: `thread-${id}-${server.thread}`,
    active: true,
    lastMessageAt: "2026-12-09T10:00:00.000Z",
    summary: "Q4 pipeline review",
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-12-09T09:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    canRename: true,
  };
}

/** Answer one of the app's requests from the test's server. */
async function answer(route: Route, server: Server) {
  const request = route.request();
  const url = new URL(request.url());
  const path = url.pathname;
  const method = request.method();
  const bots = answerBotsList(
    request.url(),
    { method, body: request.postData() ?? undefined },
    { visible: BOTS },
  );
  if (bots) return route.fulfill({ json: await bots.json() });
  if (path === `${ORGANIZATION}/deployment`)
    return route.fulfill({
      json: { edition: "team", conversationBotChange: true },
    });
  if (path === `${ORGANIZATION}/conversations` && method === "GET")
    return route.fulfill({ json: conversationPage([channelOf(server)]) });
  const [id, held] =
    path === NAMED_PATH
      ? [NAMED, server.named]
      : path === CONVERSATION_PATH
        ? [CONVERSATION, server]
        : [null, null];
  if (id && held && method === "GET")
    return route.fulfill({
      json: { conversation: conversationOf(channelOf(held, id)) },
    });
  if (id && held && method === "PATCH") {
    const body = request.postDataJSON() as { botId: string };
    const key = (await request.allHeaders())["idempotency-key"] ?? null;
    const first = key ? held.answered.get(key) : undefined;
    if (first && first.botId === body.botId)
      return route.fulfill({
        status: first.status,
        contentType: first.type,
        body: JSON.stringify(first.reply),
      });
    if (held.refuseNext) {
      held.refuseNext = false;
      const reply = {
        type: "https://open.bot/errors/conflict",
        title: "This conversation's Bot is still working.",
        status: 409,
        detail: "This conversation's Bot is still working.",
        code: "CONFLICT",
      };
      const type = "application/problem+json";
      if (key)
        held.answered.set(key, { botId: body.botId, status: 409, type, reply });
      return route.fulfill({
        status: 409,
        contentType: type,
        body: JSON.stringify(reply),
      });
    }
    held.moves.push({ botId: body.botId, key });
    held.botId = body.botId;
    held.thread += 1;
    const channel = channelOf(held, id);
    const reply = {
      botIds: channel.agentIds,
      name: channel.name,
      threadId: channel.threadId,
    };
    if (key)
      held.answered.set(key, {
        botId: body.botId,
        status: 200,
        type: "application/json",
        reply,
      });
    return route.fulfill({ json: reply });
  }
  return route.fulfill({
    status: 404,
    contentType: "application/problem+json",
    json: { type: "about:blank", title: "Not found", status: 404 },
  });
}

async function open(
  engine: string,
  theme: "light" | "dark",
  window: { width: number; height: number },
  server: Server,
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
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/cards.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return answer(route, server);
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/cards.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .locator('[data-part="card-offer"] [data-move-card]:not([data-busy])')
    .waitFor({ timeout: 15_000 });
  await page
    .locator('[data-part="card-named"] [data-move-card]:not([data-busy])')
    .waitFor({ timeout: 15_000 });
  await page
    .getByRole("button", { name: "Move conversation to another Bot…" })
    .waitFor({ timeout: 15_000 });
  await styled(page);
  return page;
}

/** Give the page the app's stylesheet for every class drawn now, and wait for it to settle. */
async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

type Drawn = { state: string; title: string; text: string; inside: boolean };

function cards(page: Page): Promise<Record<string, Drawn>> {
  return page.evaluate(() => {
    const words = (node: Element | null | undefined) =>
      (node?.textContent ?? "").replace(/\s+/g, " ").trim();
    const out: Record<string, Drawn> = {};
    for (const part of document.querySelectorAll('[data-part^="card-"]')) {
      const card = part.querySelector("[data-settings-card]");
      if (!card) continue;
      const box = card.getBoundingClientRect();
      out[part.getAttribute("data-part") ?? ""] = {
        state: card.getAttribute("data-state") ?? "",
        title: words(card.querySelector("figcaption p")),
        text: words(card),
        inside: box.left >= 0 && box.right <= innerWidth + 0.5,
      };
    }
    return out;
  }) as Promise<Record<string, Drawn>>;
}

/** A card's title, once it reads as `title`. */
async function cardSays(page: Page, title: string, part = "card-offer") {
  await page
    .locator(`[data-part="${part}"] figcaption p`, { hasText: title })
    .first()
    .waitFor({ timeout: 15_000 });
}

/** Whether every part of a card sits inside the window, the conversation's name included. */
function whole(page: Page, part: string): Promise<boolean> {
  return page.evaluate(
    (part) =>
      [
        ...document.querySelectorAll(
          `[data-part="${part}"] [data-settings-card] *`,
        ),
      ].every((element) => {
        const box = element.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth + 0.5;
      }),
    part,
  );
}

describe.skipIf(!asked)("moving a conversation to another Bot", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`from the Bot's card, the list's Move to… and This conversation, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const server: Server = { ...held("inbox"), named: held("inbox") };
          const page = await open(engine, theme, window, server);
          const shot = async (step: string) => {
            /*
             * Every step, pictures or not: the stylesheet holds only the classes drawn when it was
             * built, so a dialog opened since had none, sat unstyled at the foot of the page under
             * its own backdrop, and in CI (no pictures) a press on it never landed.
             */
            await styled(page);
            if (!shots) return;
            mkdirSync(shots, { recursive: true });
            /*
             * Back to the top, unless a menu is open: the list's rows skip painting while they are
             * out of view (content-visibility), and WebKit's whole-page picture leaves them blank.
             */
            if ((await page.getByRole("menu").count()) === 0)
              await page.evaluate(() => scrollTo(0, 0));
            await styled(page);
            await page.screenshot({
              path: join(
                shots,
                `move-conversation-${engine}-${theme}-${window.width}-${step}.png`,
              ),
              fullPage: true,
            });
          };
          try {
            await shot("1-offered");
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            const drawn = await cards(page);
            expect(Object.keys(drawn).sort()).toEqual([
              "card-named",
              "card-offer",
              "card-refused",
              "card-running",
            ]);
            for (const card of Object.values(drawn))
              expect(card.inside).toBe(true);
            expect(drawn["card-running"]).toMatchObject({
              state: "running",
              title: "Move this conversation",
            });
            expect(drawn["card-refused"]?.state).toBe("refused");
            expect(drawn["card-refused"]?.text).toContain(
              "A group conversation keeps the Bots it started with.",
            );
            // The Bot offered the Sales Bot, and nothing moved.
            expect(drawn["card-offer"]?.title).toBe("Move this conversation");
            expect(drawn["card-offer"]?.text).toContain("InboxNow");
            expect(drawn["card-offer"]?.text).toContain("Sales BotSuggested");
            expect(server.moves).toEqual([]);
            // A conversation the person named: its name above the Bots, every part inside.
            expect(drawn["card-named"]?.title).toBe("Move a conversation");
            await expectSettled(() =>
              page
                .locator(
                  `[data-part="card-named"] [data-move-conversation="${NAMED}"]`,
                )
                .count(),
            ).toBe(1);
            expect(await whole(page, "card-named")).toBe(true);
            expect(server.named.moves).toEqual([]);

            // 0. The person presses Move to Sales Bot on the named one: that one moves, once.
            await page
              .locator('[data-part="card-named"]')
              .getByRole("button", { name: "Move to Sales Bot" })
              .click();
            await cardSays(page, "Moved to Sales Bot", "card-named");
            expect(server.named.moves.map((move) => move.botId)).toEqual([
              "sales",
            ]);
            expect(server.named.moves[0]?.key).toBeTruthy();
            expect(server.moves).toEqual([]);
            expect(await whole(page, "card-named")).toBe(true);
            await shot("1b-named-moved");

            // 1. The person presses Move to Sales Bot on the card: it moves, once.
            await page
              .locator('[data-part="card-offer"]')
              .getByRole("button", { name: "Move to Sales Bot" })
              .click();
            await cardSays(page, "Moved to Sales Bot");
            expect(server.moves.map((move) => move.botId)).toEqual(["sales"]);
            expect(server.moves[0]?.key).toBeTruthy();
            await shot("2-moved-from-card");

            // 2. The conversation's row in the list: right-click, Move to…, pick Research Desk.
            await page
              .locator('[data-part="sidebar"] a')
              .first()
              .click({ button: "right" });
            const item = page.getByRole("menuitem", { name: "Move to…" });
            await item.waitFor({ timeout: 15_000 });
            await shot("3-menu-in-list");
            await item.click();
            const dialog = page.getByRole("dialog", {
              name: "Move conversation",
            });
            await dialog.waitFor({ timeout: 15_000 });
            await dialog
              .getByRole("option", {
                name: "Sales Bot, pipeline and deals, current",
              })
              .waitFor({ timeout: 15_000 });
            await shot("4-dialog-from-list");
            const box = await dialog.boundingBox();
            expect(box).not.toBeNull();
            if (box) {
              expect(box.x).toBeGreaterThanOrEqual(0);
              expect(box.x + box.width).toBeLessThanOrEqual(window.width + 0.5);
            }
            await dialog.getByRole("option", { name: "Research Desk" }).click();
            await dialog.waitFor({ state: "hidden", timeout: 15_000 });
            await cardSays(page, "Moved to Research Desk");
            expect(server.moves.map((move) => move.botId)).toEqual([
              "sales",
              "research",
            ]);

            // 3. This conversation, in the Bot's panel: back to Inbox, and the card offers again.
            await page
              .getByRole("button", {
                name: "Move conversation to another Bot…",
              })
              .click();
            await dialog.waitFor({ timeout: 15_000 });
            await styled(page);
            await dialog
              .getByRole("option", { name: "Inbox, email triage" })
              .click();
            await dialog.waitFor({ state: "hidden", timeout: 15_000 });
            await cardSays(page, "Move this conversation");
            expect(server.moves.map((move) => move.botId)).toEqual([
              "sales",
              "research",
              "inbox",
            ]);
            await shot("5-back-from-panel");

            // 4. The card again, the same move as in 1: a move of its own, under a key of its own.
            await page
              .locator('[data-part="card-offer"]')
              .getByRole("button", { name: "Move to Sales Bot" })
              .click();
            await cardSays(page, "Moved to Sales Bot");
            expect(server.botId).toBe("sales");

            // 5. The list's Move to… again, the same move as in 2.
            await page
              .locator('[data-part="sidebar"] a')
              .first()
              .click({ button: "right" });
            await page.getByRole("menuitem", { name: "Move to…" }).click();
            await dialog.waitFor({ timeout: 15_000 });
            await styled(page);
            await dialog.getByRole("option", { name: "Research Desk" }).click();
            await dialog.waitFor({ state: "hidden", timeout: 15_000 });
            await cardSays(page, "Moved to Research Desk");
            expect(server.botId).toBe("research");
            expect(server.moves.map((move) => move.botId)).toEqual([
              "sales",
              "research",
              "inbox",
              "sales",
              "research",
            ]);
            const keys = server.moves.map((move) => move.key);
            expect(new Set(keys).size).toBe(keys.length);

            // 6. A move the server refuses, picked again once it can be made: it is made.
            server.refuseNext = true;
            await page
              .locator('[data-part="sidebar"] a')
              .first()
              .click({ button: "right" });
            await page.getByRole("menuitem", { name: "Move to…" }).click();
            await dialog.waitFor({ timeout: 15_000 });
            await styled(page);
            const inbox = dialog.getByRole("option", {
              name: "Inbox, email triage",
            });
            await inbox.click();
            await dialog.getByRole("alert").waitFor({ timeout: 15_000 });
            expect(server.botId).toBe("research");
            await inbox.click();
            await dialog.waitFor({ state: "hidden", timeout: 15_000 });
            expect(server.botId).toBe("inbox");
          } finally {
            await page.close();
          }
        }, 90_000);
});
