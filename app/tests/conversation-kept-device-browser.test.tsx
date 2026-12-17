import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type {
  Browser,
  BrowserContext,
  BrowserType,
  Page,
} from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { personBody } from "./accounts-api";
import { bundle, packageDir, stylesheet } from "./artifacts-screens.harness";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { isPhoenixFrame } from "./phoenix-frame";
import { test } from "./renderer-crash";

/**
 * A recent conversation opens at once after a reload, from the copy kept on this device, and then
 * shows what the server holds now. In a real browser, Chromium and WebKit (Safari and OpenBot
 * Desktop), with the real sidebar, the real conversation and this browser's real IndexedDB.
 *
 * FOUND (16 Dec 2026): opening an existing conversation, one some way down the list with some
 * length, took seconds. A conversation was kept only in memory (src/lib/copilot/kept-transcripts.ts),
 * so after a reload, or OpenBot Desktop started again, every one waited on its whole history read
 * before anything showed. Now the person's recent ones are kept on the device too.
 *
 * This proves, with the history read held back as a hosted read of a long thread is:
 *
 * - a long, recent conversation, reloaded, draws from its copy while its read is still held, and
 *   then shows what was added on another device once the read answers;
 * - an older conversation, opened 8 days ago and no longer in the top 20 of the list, waits on the
 *   server as before, and its copy is gone;
 * - its copy is written once when a turn streamed in from another device is over, never while it
 *   streams, and never while the app sits idle;
 * - signing out leaves nothing of it in this browser.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/conversation-kept-device-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as conversation-kept-device-<step>-<engine>.png,
 * OPENBOT_APP_THEME=dark draws it dark, and OPENBOT_APP_SLOW_MS=3000 lets the reloaded read answer
 * after 3 seconds, to measure a tree without the copy against one with it.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const theme = process.env.OPENBOT_APP_THEME === "dark" ? "dark" : "light";
/**
 * For measuring only: the reloaded conversation's held read answers after this many ms, as a slow
 * server's does, so a tree without the copy still draws, and how long it took is logged.
 */
const slowMs = Number(process.env.OPENBOT_APP_SLOW_MS ?? 0);
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const origin = () => `http://127.0.0.1:${port}`;
const ORGANIZATION = "/api/v2/organizations/default";

/** How long an ordinary history read takes to answer here. */
const READ_MS = 300;
/** A whole idle stretch: an idle app writes nothing in it. */
const IDLE_MS = 20_000;

const PLAN_THREAD = "plan-thread";
const NOTES_THREAD = "notes-thread";
const OLD_THREAD = "old-thread";

/** A long conversation: two hundred turns, its last answer at the bottom. */
const PLAN_TURNS = 200;
const PLAN_LAST_ANSWER = "The plan has three steps: write, review, ship.";
const PLAN_LIVE_QUESTION = "Can we ship on Friday?";
const PLAN_LIVE_ANSWER = "Yes: Friday works, the review is done by Thursday.";
const PLAN_ADDED = "Added on another device: the press release is ready.";
const NOTES_ANSWER = "Here are the notes from today.";
const OLD_ANSWER = "Last month's budget was approved in full.";

/** What the store holds of each thread, and what was added to it since. */
const added = { live: false, plan: false };
function storedMessages(
  threadId: string,
): { id: string; [field: string]: unknown }[] {
  if (threadId === PLAN_THREAD) {
    const turns = Array.from({ length: PLAN_TURNS - 1 }, (_, index) => [
      {
        id: `plan-${index}-asked`,
        role: "user",
        content: `Question ${index + 1} about the launch.`,
      },
      {
        id: `plan-${index}-answer`,
        role: "assistant",
        content: `Answer ${index + 1}: ${"a careful note about the launch, ".repeat(6)}`,
      },
    ]).flat();
    return [
      ...turns,
      { id: "plan-asked", role: "user", content: "What is the plan?" },
      { id: "plan-answer", role: "assistant", content: PLAN_LAST_ANSWER },
      ...(added.live
        ? [
            liveAsked ?? {
              id: "live-asked",
              role: "user",
              content: PLAN_LIVE_QUESTION,
            },
            { id: "live-answer", role: "assistant", content: PLAN_LIVE_ANSWER },
          ]
        : []),
      ...(added.plan
        ? [{ id: "plan-added", role: "assistant", content: PLAN_ADDED }]
        : []),
    ];
  }
  if (threadId === NOTES_THREAD)
    return [
      { id: "notes-asked", role: "user", content: "Notes from the meeting?" },
      { id: "notes-answer", role: "assistant", content: NOTES_ANSWER },
    ];
  return [
    { id: "old-asked", role: "user", content: "How did the budget go?" },
    { id: "old-answer", role: "assistant", content: OLD_ANSWER },
  ];
}

/** Every history read asked, in order: the thread, the message it asked after, and when it answered. */
const asks: { threadId: string; after: string | null; answered: boolean }[] =
  [];

/** Threads whose history reads don't answer until the test lets them. */
const held = new Map<string, Promise<void>>();
function hold(threadId: string): () => void {
  let release = () => {};
  held.set(
    threadId,
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  return () => {
    held.delete(threadId);
    release();
  };
}

/** As Intelligence answers `GET /api/threads/:id/messages`, with `after` (see conversation-kept-browser). */
function threadBody(threadId: string, after: string | null) {
  const messages = storedMessages(threadId);
  if (after === null) return { messages };
  const at = messages.findIndex((message) => message.id === after);
  return at >= 0
    ? {
        messages: messages.slice(at + 1),
        after: { messageId: after, found: true },
      }
    : { messages, after: { messageId: after, found: false } };
}

const BOT = {
  ...getGetBotResponseMock().bot,
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
  hidden: false,
};
/** A Bot that runs inside OpenBot. */
const PLAN_BOT = {
  ...BOT,
  id: "plan-bot",
  name: "Plan Bot",
  builtIn: true,
  runsOnOpenBotModel: true,
  endpoint: null,
  framework: "OpenBot",
};
/** A Bot connected over AG-UI, at an address of its own. */
const NOTES_BOT = {
  ...BOT,
  id: "notes-bot",
  name: "Notes Bot",
  builtIn: false,
  runsOnOpenBotModel: false,
  endpoint: "https://agents.example/notes",
  framework: "LangChain",
};
const OLD_BOT = { ...PLAN_BOT, id: "old-bot", name: "Old Bot" };
const BOTS = [PLAN_BOT, NOTES_BOT, OLD_BOT];

let port = 0;
let server: ReturnType<typeof Bun.serve> | undefined;

/** The thread a conversation holds, by its id. */
function threadOfConversation(conversationId: string): string {
  return conversationId.replace("-conversation", "-thread");
}
function threadOfBot(botId: string): string {
  return botId.replace("-bot", "-thread");
}

/** What the server answers: a status and a body, or nothing for an address it does not have. */
function answer(
  path: string,
  method: string,
): { status?: number; json?: unknown } | undefined {
  if (path === "/api/copilotkit/info")
    return {
      json: {
        version: "fixture",
        agents: Object.fromEntries(
          BOTS.map((bot) => [
            bot.id,
            { description: "Fixture", capabilities: {} },
          ]),
        ),
        mode: "intelligence",
        intelligence: { wsUrl: `ws://127.0.0.1:${port}/client` },
        telemetryDisabled: true,
      },
    };
  const connect = path.match(/\/agent\/([^/]+)\/connect$/);
  if (connect) {
    const threadId = threadOfBot(connect[1] ?? "");
    return {
      json: {
        threadId,
        runId: null,
        joinToken: "join-token",
        realtime: {
          clientUrl: `ws://127.0.0.1:${port}/client`,
          topic: `thread:${threadId}`,
        },
      },
    };
  }
  const joinToken = path.match(/\/conversations\/([^/]+)\/join-tokens$/);
  if (joinToken) {
    const threadId = threadOfConversation(joinToken[1] ?? "");
    return {
      status: 201,
      json: {
        joinToken: "join-token",
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        threadId,
        runId: null,
        realtime: {
          clientUrl: `ws://127.0.0.1:${port}/client`,
          topic: `thread:${threadId}`,
        },
      },
    };
  }
  const bot = path.match(/\/bots\/([^/]+)$/);
  if (bot)
    return { json: { bot: BOTS.find((one) => one.id === bot[1]) ?? BOT } };
  if (path === `${ORGANIZATION}/bots`)
    return { json: { bots: BOTS, nextCursor: null } };
  if (/\/bots\/[^/]+\/grants$/.test(path)) return { json: botGrantsBody() };
  if (/\/bots\/[^/]+\/components$/.test(path))
    return { json: { components: [], nextCursor: null } };
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return { json: { capabilities: {}, enforced: false } };
  if (path === `${ORGANIZATION}/people/me`)
    return {
      json: {
        person: personBody({
          id: "dana",
          name: "Dana Reyes",
          email: "dana.reyes@northwind.example",
          role: "admin",
        }),
        openbotVersion: "v1.2.3",
      },
    };
  if (path === `${ORGANIZATION}/deployment`)
    return {
      json: {
        generativeUi: true,
        selfHostBanner: false,
        // Not a computer of one's own: Sign out is offered.
        localEvaluation: false,
        edition: "team",
        authProviders: [],
        ssoConfigured: false,
        ssoRequired: false,
      },
    };
  if (path === "/api/auth/sign-out" && method === "POST")
    return { json: { success: true } };
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return { status: 204 };
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return { json: { sessions: [], nextCursor: null } };
  return undefined;
}

/** The person's message that started the run, as the store keeps it once the run is over. */
let liveAsked: { id: string; role: string; content: unknown } | undefined;
/** Let go by the test to end the run once it has looked at the page mid-answer. */
let finishRun: () => void = () => {};
const runOver = () =>
  new Promise<void>((resolve) => {
    finishRun = resolve;
  });

/**
 * The run the person's message started, as the gateway sends it to the page's run channel: it
 * starts, its answer comes in a word at a time, and it ends once the test lets it. Then the store
 * holds the turn, as the run's own writes put it there.
 */
async function streamRun(send: (name: string, payload: unknown) => void) {
  const ending = runOver();
  let seq = 0;
  const event = (fields: Record<string, unknown>) => {
    seq += 1;
    send("ag_ui_event", {
      ...fields,
      threadId: PLAN_THREAD,
      runId: "live-run",
      run_id: "live-run",
      metadata: { cpki_event_id: `live-${seq}`, cpki_event_seq: seq },
    });
  };
  event({ type: "RUN_STARTED" });
  event({
    type: "TEXT_MESSAGE_START",
    messageId: "live-answer",
    role: "assistant",
  });
  for (const word of PLAN_LIVE_ANSWER.split(" ")) {
    event({
      type: "TEXT_MESSAGE_CONTENT",
      messageId: "live-answer",
      delta: `${word} `,
    });
    // clock: a word at a time, as a model streams, so the page draws the answer as it comes.
    await Bun.sleep(150);
  }
  await ending;
  event({ type: "TEXT_MESSAGE_END", messageId: "live-answer" });
  added.live = true;
  event({ type: "RUN_FINISHED" });
  send("stream_idle", { latestEventId: `live-${seq}` });
}

async function reply(request: Request, url: URL): Promise<Response> {
  const path = url.pathname;
  if (path === "/conversation.js")
    return new Response(script, {
      headers: { "content-type": "text/javascript" },
    });
  if (path.startsWith("/files/")) {
    const font = join(
      packageDir("@fontsource-variable/inter"),
      "files",
      path.split("/").pop() ?? "",
    );
    if (existsSync(font)) return new Response(Bun.file(font));
  }
  // The person's message starts a run: its answer comes over the run's own channel.
  if (path.endsWith("/plan-bot/run") && request.method === "POST") {
    const input = (await request.json()) as {
      messages: { id: string; role: string; content: unknown }[];
    };
    liveAsked = input.messages.findLast((message) => message.role === "user");
    return Response.json({
      threadId: PLAN_THREAD,
      runId: "live-run",
      joinToken: "join-token",
      realtime: {
        clientUrl: `ws://127.0.0.1:${port}/client`,
        topic: `thread:${PLAN_THREAD}`,
      },
    });
  }
  if (path.startsWith("/api/")) {
    const thread = path.match(/\/threads\/([^/]+)\/messages$/);
    if (thread) {
      const threadId = decodeURIComponent(thread[1] ?? "");
      const ask = {
        threadId,
        after: url.searchParams.get("after"),
        answered: false,
      };
      asks.push(ask);
      await Bun.sleep(READ_MS);
      await held.get(threadId);
      const body = threadBody(threadId, ask.after);
      ask.answered = true;
      return Response.json(body);
    }
    const said = answer(path, request.method);
    if (!said) return Response.json({ detail: "Not found." }, { status: 404 });
    return said.json === undefined
      ? new Response(null, { status: said.status ?? 200 })
      : Response.json(said.json, { status: said.status ?? 200 });
  }
  return new Response(
    `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
    { headers: { "content-type": "text/html" } },
  );
}

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, bun) {
      const url = new URL(request.url);
      if (request.headers.get("upgrade") === "websocket")
        return bun.upgrade(request, { data: {} })
          ? undefined
          : new Response("upgrade failed", { status: 400 });
      return reply(request, url);
    },
    websocket: {
      message(socket, message) {
        if (!isPhoenixFrame(message)) return;
        const [joinRef, ref, topic, name, params] = JSON.parse(
          String(message),
        ) as [string | null, string | null, string, string, unknown];
        socket.send(
          JSON.stringify([
            joinRef,
            ref,
            topic,
            "phx_reply",
            { status: "ok", response: {} },
          ]),
        );
        if (name !== "phx_join") return;
        const send = (event: string, payload: unknown) => {
          if (socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, topic, event, payload]));
        };
        // A run's own channel: the run, live.
        if ((params as { stream_mode?: unknown })?.stream_mode === "run") {
          void streamRun(send);
          return;
        }
        // Every thread is at rest: nothing to replay, and its history comes from the read.
        send("replay_complete", { latestEventId: null });
        send("stream_idle", { latestEventId: null });
      },
    },
  });
  port = server.port ?? 0;
  script = await bundle("conversation-kept-device.fixture.tsx");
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
  server?.stop(true);
}, BROWSER_TEARDOWN_MS);

async function shoot(page: Page, step: string, engine: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  // Past the colours' transition a stylesheet added late starts; a read may be held on purpose.
  await still(page, { heldReads: true });
  await page.screenshot({
    path: join(shots, `conversation-kept-device-${step}-${engine}.png`),
  });
}

/** The conversation's words as drawn. */
async function words(page: Page): Promise<string> {
  const main = page.locator("main").last();
  if ((await main.count()) === 0) return "";
  return (await main.innerText()).replace(/\s+/g, " ");
}

/** Switch to a conversation with the sidebar, as a person does. */
async function switchTo(page: Page, summary: string) {
  await page
    .getByRole("link", { name: new RegExp(summary) })
    .first()
    .click();
}

const DATABASE = "openbot-kept-reads";
const PLAN_KEY = "openbot-reads:dana:conversation:default:plan-thread";
const OLD_KEY = "openbot-reads:dana:conversation:default:old-thread";
const INDEX_KEY = "openbot-reads:dana:conversations";

/** Everything this browser keeps, by key, from the app's own IndexedDB store. */
function keptOnDevice(page: Page): Promise<Record<string, string>> {
  return page.evaluate(async (name) => {
    const database = await new Promise<IDBDatabase | null>((resolve) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    });
    if (!database?.objectStoreNames.contains("reads")) {
      database?.close();
      return {};
    }
    const store = database.transaction("reads").objectStore("reads");
    const [keys, values] = await Promise.all(
      [store.getAllKeys(), store.getAll()].map(
        (request) =>
          new Promise<unknown[]>((resolve) => {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => resolve([]);
          }),
      ),
    );
    database.close();
    return Object.fromEntries(
      (keys ?? []).map((key, index) => [String(key), String(values?.[index])]),
    );
  }, DATABASE);
}

/**
 * Once this browser's copy of a conversation holds `text`, and the index lists that very copy, by
 * its signature (kept-transcripts.ts, `signatureOf`). The app writes the copy, then the index after
 * it, in one queue: a test that starts counting writes once the copy is there would otherwise count
 * the index's write still on its way.
 */
async function keptHolds(page: Page, key: string, text: string) {
  // Looked at in the page until it does; a copy never written meets the test's own timeout.
  await page.waitForFunction(
    async ([name, key, text, indexKey]) => {
      // The app's own signature of what it wrote: its length and an FNV-1a hash.
      const signatureOf = (body: string) => {
        let hash = 0x811c9dc5;
        for (let at = 0; at < body.length; at += 1) {
          hash ^= body.charCodeAt(at);
          hash = Math.imul(hash, 0x01000193);
        }
        return `${body.length}:${(hash >>> 0).toString(36)}`;
      };
      const database = await new Promise<IDBDatabase | null>((resolve) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
      });
      if (!database?.objectStoreNames.contains("reads")) {
        database?.close();
        return false;
      }
      const store = database.transaction("reads").objectStore("reads");
      const read = (one: string) =>
        new Promise<unknown>((resolve) => {
          const request = store.get(one);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => resolve(undefined);
        });
      const [value, index] = await Promise.all([read(key), read(indexKey)]);
      database.close();
      if (typeof value !== "string" || !value.includes(text)) return false;
      if (typeof index !== "string") return false;
      // The index's entry for this copy, signed as the copy now is: a copy of another length, or of
      // the same length and other content, is not the one it lists.
      const threadId = key.split(":").pop();
      const entries = (
        JSON.parse(index) as {
          entries?: { threadId?: string; signature?: string }[];
        }
      ).entries;
      const signature = signatureOf(value);
      return (
        entries?.some(
          (entry) =>
            entry.threadId === threadId && entry.signature === signature,
        ) === true
      );
    },
    [DATABASE, key, text, INDEX_KEY] as const,
    { polling: 250, timeout: 30_000 },
  );
}

/** Make a kept conversation's record say it was opened and saved `days` ago. */
function openedDaysAgo(page: Page, threadId: string, days: number) {
  return page.evaluate(
    async ([name, key, threadId, days]) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const store = () =>
        database.transaction("reads", "readwrite").objectStore("reads");
      const index = await new Promise<string>((resolve) => {
        const request = store().get(key);
        request.onsuccess = () => resolve(request.result);
      });
      const parsed = JSON.parse(index) as {
        entries: { threadId: string; openedAt: number; savedAt: number }[];
      };
      const at = Date.now() - days * 24 * 60 * 60_000;
      for (const entry of parsed.entries)
        if (entry.threadId === threadId) {
          entry.openedAt = at;
          entry.savedAt = at;
        }
      await new Promise<void>((resolve) => {
        const request = store().put(JSON.stringify(parsed), key);
        request.onsuccess = () => resolve();
      });
      database.close();
    },
    [DATABASE, INDEX_KEY, threadId, days] as const,
  );
}

/**
 * How long the page writes nothing to the device before the first open's saving counts as over.
 * The app keeps a conversation at rest each time what it shows changes (channel-chat.tsx), so a
 * first open can save twice when a part of it (its settled steps) comes in after its history.
 */
const SETTLED_MS = 1_000;

/**
 * Every write the page makes to the device, from the moment it loads, and the time of the last one
 * (`performance.now()`), so the test can tell when the first open's saving is over (`writesSettle`).
 */
async function noteWritesFromLoad(page: Page) {
  await page.addInitScript(() => {
    const noted = window as unknown as {
      lastWriteAt: number;
      writesFromLoad: { key: string; kind: string; at: number }[];
    };
    noted.lastWriteAt = 0;
    noted.writesFromLoad = [];
    const note = (key: string, kind: string) => {
      noted.lastWriteAt = performance.now();
      noted.writesFromLoad.push({
        key,
        kind,
        at: Math.round(noted.lastWriteAt),
      });
    };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      value: unknown,
      key?: IDBValidKey,
    ) {
      note(String(key), "put");
      return put.call(this, value, key);
    };
    const remove = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (key: IDBValidKey) {
      note(String(key), "delete");
      return remove.call(this, key);
    };
  });
}

/** Once the page has written nothing to the device for {@link SETTLED_MS}. */
async function writesSettle(page: Page) {
  await page.waitForFunction(
    (settledMs) =>
      performance.now() -
        (window as unknown as { lastWriteAt: number }).lastWriteAt >=
      settledMs,
    SETTLED_MS,
    { polling: 100, timeout: 30_000 },
  );
}

type Write = {
  key: string;
  kind: "put" | "delete" | "clear";
  /** What an index write wrote, so a write that should not be there says what it was. */
  value?: string;
};

/** Every write the page makes from now on to IndexedDB, and to `localStorage`. */
async function countWrites(page: Page) {
  await page.evaluate(() => {
    const seen: { key: string; kind: string; value?: string }[] = [];
    (window as unknown as { writes: typeof seen }).writes = seen;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      value: unknown,
      key?: IDBValidKey,
    ) {
      // The index is small: what it said is kept with its write. A copy is only named.
      seen.push({
        key: String(key),
        kind: "put",
        ...(String(key).endsWith(":conversations") && typeof value === "string"
          ? { value }
          : {}),
      });
      return put.call(this, value, key);
    };
    const remove = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (key: IDBValidKey) {
      seen.push({ key: String(key), kind: "delete" });
      return remove.call(this, key);
    };
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith("openbot-reads:")) seen.push({ key, kind: "put" });
      return set.call(this, key, value);
    };
  });
  return () =>
    page.evaluate(() =>
      (window as unknown as { writes: Write[] }).writes.splice(0),
    );
}

/** The conversation's last answer drawn, and when, on the page's own clock since it loaded. */
function drawnAt(page: Page, text: string): Promise<number> {
  return page
    .waitForFunction(
      (text) =>
        document.querySelector("main")?.textContent?.includes(text)
          ? performance.now()
          : false,
      text,
      { polling: "raf", timeout: 30_000 },
    )
    .then((handle) => handle.jsonValue() as Promise<number>);
}

describe.skipIf(!asked)("a recent conversation on this device", () => {
  for (const engine of engines)
    test(`opens at once after a reload, then shows the server's version; an older one waits; written once a turn is over; nothing kept past a sign-out, in ${engine}`, async () => {
      added.live = false;
      added.plan = false;
      asks.length = 0;
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      // A browser of its own: nothing kept by another test.
      const context: BrowserContext = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      page.on("pageerror", (error) => console.error(error));
      await noteWritesFromLoad(page);
      try {
        // First open: nothing kept, so it waits on its read, and is kept once it is in.
        await page.goto(`${origin()}/channel/plan-conversation`);
        const firstDrawn = await drawnAt(page, PLAN_LAST_ANSWER);
        await keptHolds(page, PLAN_KEY, PLAN_LAST_ANSWER);
        await shoot(page, "plan-first-open", engine);
        /*
         * And its saving over: a first open whose settled steps come in after its history is kept at
         * rest twice, and the second save's index write, after its copy, would land in the window
         * below. FOUND IN WEBKIT CI on PR 4255 (run 50147685613): one index write counted while the
         * answer streamed, with no copy written beside it. Said in the log either way.
         */
        await writesSettle(page);
        console.log(
          `[${engine}] writes as it first opened: ${JSON.stringify(
            await page.evaluate(
              () =>
                (window as unknown as { writesFromLoad: unknown })
                  .writesFromLoad,
            ),
          )}`,
        );

        // The person asks, and the answer streams in: nothing is written while it streams.
        const writes = await countWrites(page);
        const composer = page.getByRole("textbox", { name: /message/i });
        await composer.fill(PLAN_LIVE_QUESTION);
        await composer.press("Enter");
        await page
          .getByText(/Friday works/)
          .first()
          .waitFor({ timeout: 15_000 });
        await shoot(page, "plan-streaming", engine);
        const whileStreaming = await writes();
        finishRun();
        expect(
          whileStreaming.filter((one) => one.key.startsWith("openbot-reads:")),
        ).toEqual([]);
        // Once it is over, its copy is written: once.
        await keptHolds(page, PLAN_KEY, PLAN_LIVE_ANSWER);
        // clock: past any second save that would follow, so one would be counted.
        await page.waitForTimeout(2_000);
        const afterTurn = await writes();
        console.log(
          `[${engine}] writes once the turn was over: ${JSON.stringify(afterTurn)}`,
        );
        expect(
          afterTurn.filter((one) => one.key === PLAN_KEY && one.kind === "put"),
        ).toHaveLength(1);
        // And none at all while the app sits idle.
        // clock: what is measured is how often storage is written over this long, idle.
        await page.waitForTimeout(IDLE_MS);
        expect(await writes()).toEqual([]);

        // Two more conversations, one of them older: opened, then left.
        await switchTo(page, "Meeting notes");
        await page.getByText(NOTES_ANSWER).waitFor({ timeout: 15_000 });
        await switchTo(page, "Last month's budget");
        await page.getByText(OLD_ANSWER).waitFor({ timeout: 15_000 });
        await keptHolds(page, OLD_KEY, OLD_ANSWER);
        await switchTo(page, "Launch plan");
        await page.getByText(PLAN_LIVE_ANSWER).waitFor({ timeout: 15_000 });
        // The older one was last opened 8 days ago, and is not in the top 20 of the list.
        await openedDaysAgo(page, OLD_THREAD, 8);

        // Reloaded with the plan's read held, and a message added on another device meanwhile.
        added.plan = true;
        const letPlanAnswer = hold(PLAN_THREAD);
        // Measuring: the server answers after this long, as a slow one would, rather than when let.
        const slow = slowMs ? setTimeout(letPlanAnswer, slowMs) : undefined;
        const readsBefore = asks.length;
        let reloadedDrawn: number;
        try {
          await page.reload();
          reloadedDrawn = await drawnAt(page, PLAN_LIVE_ANSWER);
          const planReads = asks
            .slice(readsBefore)
            .filter((ask) => ask.threadId === PLAN_THREAD);
          console.log(
            `[${engine}] reloaded, the long conversation's last message drawn ${Math.round(reloadedDrawn)} ms after the page loaded, its read ${planReads.some((ask) => ask.answered) ? "answered" : "still out"}`,
          );
          // Drawn from the copy: the read that would bring it has not answered.
          expect(planReads.every((ask) => !ask.answered)).toBe(true);
          expect(await words(page)).toContain(PLAN_LAST_ANSWER);
          expect(await words(page)).not.toContain(PLAN_ADDED);
          await shoot(page, "plan-reloaded-kept", engine);
        } finally {
          clearTimeout(slow);
          letPlanAnswer();
        }
        // Then the server's version: what was added on the other device comes in.
        await page.getByText(PLAN_ADDED).waitFor({ timeout: 15_000 });
        await shoot(page, "plan-reloaded-fresh", engine);
        const fresh = await words(page);
        expect(fresh.split(PLAN_LIVE_ANSWER).length - 1).toBe(1);
        expect(fresh.split(PLAN_ADDED).length - 1).toBe(1);
        console.log(
          `[${engine}] long conversation (${PLAN_TURNS} turns), last message drawn after the page loaded: first open ${Math.round(firstDrawn)} ms, reloaded ${Math.round(reloadedDrawn)} ms with its read held`,
        );

        // The older one is no longer kept: it waits on the server, as before.
        expect(Object.keys(await keptOnDevice(page))).not.toContain(OLD_KEY);
        const letOldAnswer = hold(OLD_THREAD);
        try {
          await switchTo(page, "Last month's budget");
          await page.getByRole("textbox").first().waitFor({ timeout: 15_000 });
          // clock: a moment for anything kept to draw; nothing should.
          await page.waitForTimeout(1_000);
          expect(await words(page)).not.toContain(OLD_ANSWER);
          await shoot(page, "old-waits-on-server", engine);
        } finally {
          letOldAnswer();
        }
        await page.getByText(OLD_ANSWER).waitFor({ timeout: 15_000 });

        // Signed out, from the account menu: nothing of any conversation is left in this browser.
        await switchTo(page, "Launch plan");
        await page.getByText(PLAN_ADDED).waitFor({ timeout: 15_000 });
        await page
          .getByRole("button", { name: /Dana Reyes/ })
          .first()
          .click();
        await page
          .getByRole("menuitem", { name: "Sign out" })
          .dispatchEvent("click");
        await page.waitForURL(/\/sign/);
        expect(await keptOnDevice(page)).toEqual({});
        expect(
          await page.evaluate(() =>
            Object.keys(window.localStorage).filter((key) =>
              key.startsWith("openbot-reads:"),
            ),
          ),
        ).toEqual([]);
      } finally {
        await context.close();
      }
    }, 150_000);
});
