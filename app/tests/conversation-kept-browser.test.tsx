import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * Going back to a conversation draws it at once, in a real browser, and then shows what the server
 * holds now.
 *
 * Each conversation is drawn from nothing when it is opened: its thread is joined and its history
 * read, and until that read answers there was nothing on screen. The app now keeps what each
 * conversation showed (src/lib/copilot/kept-transcripts.ts), in memory for this page, and draws it
 * while the history is read again. This proves, with the real sidebar and the real conversation:
 *
 * - back in a conversation, its messages are on screen before its history read answers, and a
 *   message added since on another device comes in once it does, for a built-in Bot and a Bot
 *   connected over AG-UI alike;
 * - that read asks only for what follows the turn before the newest (`after=`), is sent only that,
 *   and the whole conversation is still on screen, each message once;
 * - signed out with a conversation open, and back, nothing of it is kept: it loads as a
 *   conversation never opened;
 * - a Bot still running a command on another device reads as running when its conversation is
 *   opened again, never as interrupted.
 *
 * The history read is held back here, as a hosted read of a long thread is, so what is on screen
 * before it answers is plain.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/conversation-kept-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as conversation-kept-<step>-<engine>-<theme>.png.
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
const origin = () => `http://127.0.0.1:${port}`;
const ORGANIZATION = "/api/v2/organizations/default";

/** How long a history read takes to answer: long enough that what shows before it is plain. */
const READ_MS = 2_500;
/** Back in a conversation, what was kept is on screen within this. */
const AT_ONCE_MS = 700;

const PLAN_THREAD = "plan-thread";
const NOTES_THREAD = "notes-thread";
const WORK_THREAD = "work-thread";

const PLAN_EARLIER_QUESTION = "Who is on the launch team?";
const PLAN_EARLIER_ANSWER = "Ana, Ben and Chloe are on the launch team.";
const PLAN_QUESTION = "What is the plan for the launch?";
const PLAN_ANSWER = "The plan has three steps: write, review, ship.";
const PLAN_ADDED = "Added on another device: ship on Friday.";
const NOTES_QUESTION = "Notes from the meeting?";
const NOTES_ANSWER = "Here are the notes from today.";
const NOTES_ADDED = "Added on another device: the budget is approved.";
const WORK_QUESTION = "Run the tests, please.";
const WORK_COMMAND = "npm test";

/** What the store holds of each thread, and what was added to it on another device since. */
const added = { plan: false, notes: false };
function storedMessages(threadId: string): unknown[] {
  if (threadId === PLAN_THREAD)
    return [
      // A turn before the newest: what a read of a conversation opened again asks after.
      {
        id: "plan-earlier-asked",
        role: "user",
        content: PLAN_EARLIER_QUESTION,
      },
      {
        id: "plan-earlier-answer",
        role: "assistant",
        content: PLAN_EARLIER_ANSWER,
      },
      { id: "plan-asked", role: "user", content: PLAN_QUESTION },
      { id: "plan-answer", role: "assistant", content: PLAN_ANSWER },
      ...(added.plan
        ? [{ id: "plan-added", role: "assistant", content: PLAN_ADDED }]
        : []),
    ];
  if (threadId === NOTES_THREAD)
    return [
      { id: "notes-asked", role: "user", content: NOTES_QUESTION },
      { id: "notes-answer", role: "assistant", content: NOTES_ANSWER },
      ...(added.notes
        ? [{ id: "notes-added", role: "assistant", content: NOTES_ADDED }]
        : []),
    ];
  return [
    { id: "work-asked", role: "user", content: WORK_QUESTION },
    {
      id: "work-answer",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "work-command",
          type: "function",
          function: {
            name: "computer_run_command",
            arguments: JSON.stringify({ command: WORK_COMMAND }),
          },
        },
      ],
    },
  ];
}
/**
 * Each history read in the current test, in the order asked: the message it asked after, and how
 * many it was sent.
 */
const asks: { threadId: string; after: string | null; sent: number }[] = [];
/** The plan thread's history reads, in the order asked. */
const planAsks = () => asks.filter((ask) => ask.threadId === PLAN_THREAD);
/** Told each time a history read is asked. */
const onAsk = new Set<() => void>();

/**
 * The first read of a thread, from its `from`th on, that `matches`, once the server is asked it.
 *
 * WAITED FOR, NOT SAMPLED. A conversation opened again draws what was kept the moment it mounts,
 * and asks for its history after, so at the instant the kept words are on screen the read may not
 * have reached the server yet. Counting reads then failed under load (2 where 3 was meant).
 * Settled only by the server being asked: a read never asked meets the test's own timeout, with no
 * timer of ours raced against it (tests/real-clock-bounds.test.ts).
 */
function askedFor(
  threadId: string,
  from: number,
  matches: (ask: (typeof asks)[number]) => boolean,
): Promise<(typeof asks)[number]> {
  return new Promise((resolve) => {
    function look() {
      const found = asks
        .filter((ask) => ask.threadId === threadId)
        .slice(from)
        .find(matches);
      if (!found) return;
      onAsk.delete(look);
      resolve(found);
    }
    onAsk.add(look);
    look();
  });
}

/**
 * The threads whose history reads don't answer until the test lets them, past {@link READ_MS}:
 * what is on screen before the read answers is then checked with the read still out, however
 * slowly the browser goes.
 */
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

/**
 * A thread's stored messages as Intelligence answers a read of them (`GET /api/threads/:id/messages`):
 * asked `after` a message it holds once, only those after it and `after: { messageId, found: true }`;
 * asked after one it doesn't, all of them and `found: false`.
 */
function threadBody(threadId: string, after: string | null) {
  const messages = storedMessages(threadId) as { id: string }[];
  if (after === null) return { messages };
  const at = messages.findIndex((message) => message.id === after);
  const once =
    at >= 0 && messages.filter((message) => message.id === after).length === 1;
  return once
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
const WORK_BOT = { ...PLAN_BOT, id: "work-bot", name: "Work Bot" };
const BOTS = [PLAN_BOT, NOTES_BOT, WORK_BOT];

let port = 0;
let server: ReturnType<typeof Bun.serve> | undefined;

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/** The thread a Bot's conversation holds, by the Bot. */
function threadOfBot(botId: string): string {
  if (botId === "plan-bot") return PLAN_THREAD;
  if (botId === "notes-bot") return NOTES_THREAD;
  return WORK_THREAD;
}

function threadOfConversation(conversationId: string): string {
  return threadOfBot(conversationId.replace("-conversation", "-bot"));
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
        runId: threadId === WORK_THREAD ? "work-run" : null,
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
  if (/\/computers\/[^/]+\/control$/.test(path))
    return {
      json: {
        holder: "bot",
        since: "2026-11-30T15:00:00.000Z",
        requested: false,
      },
    };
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

/**
 * What the gateway sends a browser that has joined a thread. The plan and notes threads are at
 * rest: nothing to replay, and their history comes from the read. The work thread's Bot is running
 * a command, started on another device: the turn so far, and the run going on.
 */
function gateway(
  topic: string,
  send: (name: string, payload: unknown) => void,
) {
  if (topic !== `thread:${WORK_THREAD}`) {
    send("replay_complete", { latestEventId: null });
    send("stream_idle", { latestEventId: null });
    return;
  }
  const event = (seq: number, fields: Record<string, unknown>) => ({
    ...fields,
    threadId: WORK_THREAD,
    runId: "work-run",
    run_id: "work-run",
    metadata: { cpki_event_id: `work-${seq}`, cpki_event_seq: seq },
  });
  for (const one of [
    event(0, { type: "RUN_STARTED" }),
    event(1, {
      type: "TOOL_CALL_START",
      toolCallId: "work-command",
      toolCallName: "computer_run_command",
      parentMessageId: "work-answer",
    }),
    event(2, {
      type: "TOOL_CALL_ARGS",
      toolCallId: "work-command",
      delta: JSON.stringify({ command: WORK_COMMAND }),
    }),
    event(3, { type: "TOOL_CALL_END", toolCallId: "work-command" }),
  ])
    send("ag_ui_event", one);
  send("replay_complete", { latestEventId: "work-3" });
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "conversation-kept.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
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
  const dir = packageDir(name ?? id);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice((name ?? id).length)}`;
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
/** The app's stylesheet for every class the fixture can draw, built once. */
let styles: string | undefined;

function html(theme: string): string {
  return `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`;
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
  if (path.startsWith("/api/")) {
    const thread = path.match(/\/threads\/([^/]+)\/messages$/);
    if (thread) {
      const threadId = decodeURIComponent(thread[1] ?? "");
      const body = threadBody(threadId, url.searchParams.get("after"));
      asks.push({
        threadId,
        after: url.searchParams.get("after"),
        sent: body.messages.length,
      });
      for (const look of onAsk) look();
      // Held back, as a hosted read of a long thread is, and while the test holds it.
      await Promise.all([sleep(READ_MS), held.get(threadId)]);
      return Response.json(body);
    }
    const said = answer(path, request.method);
    if (!said) return Response.json({ detail: "Not found." }, { status: 404 });
    return said.json === undefined
      ? new Response(null, { status: said.status ?? 200 })
      : Response.json(said.json, { status: said.status ?? 200 });
  }
  return new Response(html(url.searchParams.get("theme") ?? "light"), {
    headers: { "content-type": "text/html" },
  });
}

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
        const [joinRef, ref, topic, name] = JSON.parse(String(message)) as [
          string | null,
          string | null,
          string,
          string,
        ];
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
        gateway(topic, (event, payload) => {
          if (socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, topic, event, payload]));
        });
      },
    },
  });
  port = server.port ?? 0;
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
  server?.stop(true);
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
  theme: "light" | "dark",
  conversation: string,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${origin()}/channel/${conversation}?theme=${theme}`);
  return page;
}

/** Styled for everything now on the page, once per page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  styles = await stylesheet([...new Set(classes)]);
  await page.addStyleTag({ content: styles });
}

async function shoot(page: Page, step: string, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  // Past the colours' transition from the browser's own, which a stylesheet added late starts.
  await sleep(400);
  await page.screenshot({
    path: join(shots, `conversation-kept-${step}-${name}.png`),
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

/** The conversation's words, every frame for `ms` after `start`, each with when it was read. */
async function framesFor(page: Page, ms: number) {
  const seen: { at: number; text: string }[] = [];
  const start = Date.now();
  // Clock-bound on purpose: a hold, recording every frame for a set time so the test can prove a wrong word never showed in any of them.
  while (Date.now() - start < ms) {
    seen.push({ at: Date.now() - start, text: await words(page) });
    await sleep(16);
  }
  return seen;
}

describe.skipIf(!asked)("going back to a conversation", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      test(`draws it at once, then what the server holds now, and keeps nothing past a sign-out, in ${engine}, ${theme}`, async () => {
        added.plan = false;
        added.notes = false;
        asks.length = 0;
        const name = `${engine}-${theme}`;
        const page = await open(engine, theme, "plan-conversation");
        try {
          // Opened for the first time in this page: it loads as before.
          await page.getByText(PLAN_ANSWER).waitFor({ timeout: 15_000 });
          await shoot(page, "plan-first-open", name);
          // Nothing kept yet, so the whole history is asked for.
          expect(planAsks().filter((ask) => ask.after !== null)).toEqual([]);

          // To the conversation with the connected Bot, opened for the first time.
          await switchTo(page, "Meeting notes");
          await page.getByText(NOTES_ANSWER).waitFor({ timeout: 15_000 });
          await shoot(page, "notes-first-open", name);

          // While the person is away, a message is added to the plan on another device.
          added.plan = true;
          const planReads = planAsks().length;
          // Only what follows the turn before the newest is asked for and sent: the newest turn
          // and the message added since. Nothing was kept on the first open, so this is the read
          // of going back, whenever the first open's reads land.
          const reread = {
            threadId: PLAN_THREAD,
            after: "plan-earlier-answer",
            sent: 3,
          };

          // Back: on screen at once, before its history read has answered.
          const letPlanAnswer = hold(PLAN_THREAD);
          try {
            await switchTo(page, "Launch plan");
            // clock: the check itself: it shows within AT_ONCE_MS.
            await page.getByText(PLAN_ANSWER).waitFor({ timeout: AT_ONCE_MS });
            expect(await words(page)).not.toContain(PLAN_ADDED);
            expect(
              await askedFor(
                PLAN_THREAD,
                planReads,
                (ask) => ask.after !== null,
              ),
            ).toEqual(reread);
            // The read is still out: what is on screen is what was kept.
            expect(await words(page)).not.toContain(PLAN_ADDED);
            await shoot(page, "plan-back-kept", name);
          } finally {
            letPlanAnswer();
          }

          // Then the read answers, and what was added on the other device comes in.
          await page
            .getByText(PLAN_ADDED)
            .waitFor({ timeout: READ_MS + 5_000 });
          await shoot(page, "plan-back-fresh", name);
          const fresh = await words(page);
          expect(fresh.split(PLAN_ANSWER).length - 1).toBe(1);
          expect(fresh.split(PLAN_QUESTION).length - 1).toBe(1);
          // That one read, and no other asking after a message. The turn before the newest is
          // still on screen, once.
          expect(
            planAsks()
              .slice(planReads)
              .filter((ask) => ask.after !== null),
          ).toEqual([reread]);
          expect(fresh.split(PLAN_EARLIER_QUESTION).length - 1).toBe(1);
          expect(fresh.split(PLAN_EARLIER_ANSWER).length - 1).toBe(1);
          expect(fresh.split(PLAN_ADDED).length - 1).toBe(1);

          // The connected Bot's conversation the same way.
          added.notes = true;
          const letNotesAnswer = hold(NOTES_THREAD);
          try {
            await switchTo(page, "Meeting notes");
            // clock: the check itself: it shows within AT_ONCE_MS.
            await page.getByText(NOTES_ANSWER).waitFor({ timeout: AT_ONCE_MS });
            expect(await words(page)).not.toContain(NOTES_ADDED);
            await shoot(page, "notes-back-kept", name);
          } finally {
            letNotesAnswer();
          }
          await page
            .getByText(NOTES_ADDED)
            .waitFor({ timeout: READ_MS + 5_000 });
          await shoot(page, "notes-back-fresh", name);

          // Signed out with the notes open, from the account menu.
          const planReadsBeforeSignOut = planAsks().length;
          await page
            .getByRole("button", { name: /Dana Reyes/ })
            .first()
            .click();
          // A click as the menu hears one: the page is styled only for its pictures.
          await page
            .getByRole("menuitem", { name: "Sign out" })
            .dispatchEvent("click");
          await page.waitForURL(/\/sign/);

          // And back, in the same page: nothing of either conversation was kept.
          await switchTo(page, "Meeting notes");
          const afterSignOut = await framesFor(page, 1_200);
          await shoot(page, "notes-after-sign-out-loading", name);
          expect(
            afterSignOut.filter((frame) => frame.text.includes(NOTES_ANSWER)),
          ).toEqual([]);
          await page
            .getByText(NOTES_ADDED)
            .waitFor({ timeout: READ_MS + 5_000 });
          await shoot(page, "notes-after-sign-out-loaded", name);

          await switchTo(page, "Launch plan");
          const planAfterSignOut = await framesFor(page, 1_200);
          expect(
            planAfterSignOut.filter((frame) =>
              frame.text.includes(PLAN_ANSWER),
            ),
          ).toEqual([]);
          await page
            .getByText(PLAN_ADDED)
            .waitFor({ timeout: READ_MS + 5_000 });
          // Nothing kept past the sign-out, so the whole history is asked for again.
          const sinceSignOut = planAsks().slice(planReadsBeforeSignOut);
          expect(sinceSignOut[0]).toEqual({
            threadId: PLAN_THREAD,
            after: null,
            sent: 5,
          });
          expect(sinceSignOut.filter((ask) => ask.after !== null)).toEqual([]);
          expect(await words(page)).toContain(PLAN_EARLIER_ANSWER);
        } finally {
          await page.close();
        }
      }, 120_000);

  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      test(`a Bot still running a command on another device reads as running, never interrupted, in ${engine}, ${theme}`, async () => {
        asks.length = 0;
        const name = `${engine}-${theme}`;
        const page = await open(engine, theme, "work-conversation");
        try {
          await page
            .getByText("Running a command")
            .first()
            .waitFor({ timeout: 15_000 });
          await shoot(page, "work-first-open", name);

          await switchTo(page, "Launch plan");
          await page.getByText(PLAN_ANSWER).waitFor({ timeout: 15_000 });

          // Back while the command still runs: every frame says so, from the first.
          await switchTo(page, "Test run");
          const frames = await framesFor(page, READ_MS + 1_000);
          await shoot(page, "work-back", name);
          const misread = frames.filter(
            (frame) =>
              frame.text.includes("interrupted") ||
              frame.text.includes("Not completed"),
          );
          expect(misread).toEqual([]);
          expect(await words(page)).toContain("Running a command");
        } finally {
          await page.close();
        }
      }, 120_000);
});
