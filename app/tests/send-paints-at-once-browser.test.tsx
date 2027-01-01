import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { getGetPersonalAiConnectionResponseMock } from "@/lib/api/generated/models/models.msw";
import { getGetAccountDeletionResponseMock } from "@/lib/api/generated/people/people.msw";
import { expectSettled } from "../../tests/support/settled-read";
import { PREFERENCES_PATH, personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { browserBuild } from "./browser-bundle";
import {
  CONVERSATIONS_PATH,
  ORGANIZATION_PATH,
  ROUTE_PATH,
} from "./conversations-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Send paints the person's message, and the Bot working under it, in the frame Send is pressed,
 * with every request behind it. Reported by David: "anything you do takes 4 or 5 seconds for anything
 * to show up on the screen".
 *
 * Claude, ChatGPT and every chat built on TanStack Query or React's `useOptimistic` draw the sent
 * message at once and do the network work behind it. Here each case is sent in a real browser
 * through the app's own routes (first-message-thinking.fixture.tsx) against a server that answers
 * at the API's addresses and shapes and holds every answer: picking the Bot, making the
 * conversation, reading lists back, a file's upload, joining a conversation already open, a
 * group's send and read, the run's start and the model's first words. Every frame from Send is read
 * in the page, and the message and "Thinking" must be in it within `SHOWN_WITHIN_MS`.
 *
 * And the honest half: a group message the server refuses stays on screen with why, its words go
 * back in the box, and sending it again works.
 *
 * And from home after the app sat quiet, with the app's signed-in gate in front (`?gate=1`), which
 * runs again on the move to the placeholder: it decides from what it already knew, asking nothing.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/send-paints-at-once-browser.test.tsx
 *
 * OPENBOT_SEND_TIMINGS=1 prints each case's times (message, "Thinking", the Bot's first words).
 * OPENBOT_APP_SHOTS=<dir> saves each case 300 ms after Send, and once the Bot has answered.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const timings = process.env.OPENBOT_SEND_TIMINGS === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
/** OPENBOT_APP_THEME=dark draws every screen in the dark theme. */
const THEME: "light" | "dark" =
  process.env.OPENBOT_APP_THEME === "dark" ? "dark" : "light";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const EARLIER = "What is a spring tide?";
const EARLIER_ANSWER =
  "A spring tide is the large tide just after a new or full moon.";
const QUESTION = "And what is a neap tide, in one sentence?";
const ANSWER =
  "Ahoy: a neap tide is the small tide at the first and last quarter of the moon.";
const FIRST_WORD = "Ahoy";
const FILE_NAME = "tide-table.csv";
/**
 * How soon after Send the message and "Thinking" have to be in the page. It stays under the
 * shortest answer the server holds (`PACE`), so passing still proves nothing waited on the network.
 * Locally they show in 4 to 60 ms; a loaded CI WebKit runner has taken up to 232 ms.
 */
const SHOWN_WITHIN_MS = 350;

const BOT = {
  ...getGetBotResponseMock().bot,
  id: "tide-bot",
  name: "Tide Clerk",
  title: "Harbour master",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  visibility: "public" as const,
  runsOnOpenBotModel: false,
  // The person's own General Assistant: where a message nobody was named for goes.
  packageBotId: "general-assistant" as string | null,
};
const OTHER_BOT = {
  ...BOT,
  packageBotId: null,
  id: "moon-bot",
  name: "Moon Reader",
  title: "Almanac keeper",
};

/** How long each answer is held, in milliseconds: an OpenBot Cloud's, give or take. */
type Pace = {
  /** OpenBot picking the Bot: a model call. */
  route: number;
  /** Making a conversation. */
  create: number;
  /** Any read of a list or a record: the round trip. */
  read: number;
  /** A file's upload. */
  upload: number;
  /** Joining a conversation that is already open: the thread's replay. */
  join: number;
  /** A group taking a person's message. */
  groupSend: number;
  /** From the run's request to its RUN_STARTED. */
  runStarts: number;
  /** From RUN_STARTED to the model's first words. */
  firstWords: number;
};
const PACE: Pace = {
  route: 1200,
  create: 600,
  read: 500,
  upload: 800,
  join: 1500,
  groupSend: 500,
  runStarts: 700,
  firstWords: 1200,
};
let pace: Pace = PACE;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

type GroupLine = {
  id: string;
  role: "person" | "bot";
  personId: string | null;
  botId: string | null;
  text: string;
  status: string;
  createdAt: string;
};

/*
 * What the signed-in gate waits on as it decides (`_authed`'s `beforeLoad`), nothing on screen holds,
 * and only a write reads again: the AI connection and an account being deleted. The terms and the
 * shortened tool names are read again behind a move once they are old enough, so they are answered
 * but not counted; that the move doesn't wait for them is the timing below.
 */
const GATE_TERMS = `${ORGANIZATION_PATH}/people/me/terms`;
const GATE_AI = `${ORGANIZATION_PATH}/people/me/ai-connection`;
const GATE_READS = [GATE_AI, "/api/v2/people/me/account-deletion"];
/** Every read of `GATE_READS` the server answered, in order. */
let gateAsked: string[] = [];

let made = 0;
/** Group sends refused while true, for the failure path. */
let refuseGroupSend = false;
/** Making a conversation refused while true, for the failure path. */
let refuseCreate = false;
/** Joins whose replay the server has streamed to its end. */
let joinsReplayed = 0;
/** Who is waiting for a join's replay to have been streamed to its end. */
const replayWaiters: (() => void)[] = [];
/** Once a join's replay has been streamed to its end: when it is, not on a poll. */
const aJoinReplayed = () =>
  joinsReplayed > 0
    ? Promise.resolve()
    : new Promise<void>((done) => replayWaiters.push(done));
/**
 * While set, a join's replay waits for it after its pace: the case sent while the conversation is
 * still joining holds the join until Send, so it is that case whatever the runner's load. Paced
 * alone, a loaded WebKit runner typed the question slower than the 1.5 s replay, and the join had
 * finished before Send (CI run 48629191098, twice).
 */
let joinHeld: Promise<void> | undefined;
/** While set, making a conversation waits for it: the placeholder is looked at after the Bot is picked. */
let createHeld: Promise<void> | undefined;
const conversations = new Map<
  string,
  { threadId: string; history: boolean; ran: boolean }
>();
const groups = new Map<string, GroupLine[]>();

function reset() {
  pace = PACE;
  gateAsked = [];
  refuseGroupSend = false;
  refuseCreate = false;
  joinsReplayed = 0;
  joinHeld = undefined;
  createHeld = undefined;
  conversations.clear();
  groups.clear();
  conversations.set("existing", {
    threadId: "thread-existing",
    history: true,
    ran: false,
  });
  groups.set("existing-group", [
    line("p0", "person", null, EARLIER, -60_000),
    line("b0", "bot", BOT.id, EARLIER_ANSWER, -55_000),
  ]);
}

function line(
  id: string,
  role: GroupLine["role"],
  botId: string | null,
  text: string,
  ago = 0,
): GroupLine {
  return {
    id,
    role,
    personId: "dana",
    botId,
    text,
    status: "completed",
    createdAt: new Date(Date.now() + ago).toISOString(),
  };
}

function sse(events: () => AsyncGenerator<Record<string, unknown>>) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        for await (const event of events())
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
          );
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function run(threadId: string, runId: string): Response {
  return sse(async function* () {
    await pause(pace.runStarts);
    yield { type: "RUN_STARTED", threadId, runId };
    await pause(pace.firstWords);
    const messageId = `${runId}-answer`;
    yield { type: "TEXT_MESSAGE_START", messageId, role: "assistant" };
    yield { type: "TEXT_MESSAGE_CONTENT", messageId, delta: ANSWER };
    yield { type: "TEXT_MESSAGE_END", messageId };
    yield { type: "RUN_FINISHED", threadId, runId };
  });
}

async function groupTurn(lines: GroupLine[], messageId: string) {
  await pause(pace.runStarts);
  const reply: GroupLine = {
    ...line(`${messageId}:${BOT.id}`, "bot", BOT.id, ""),
    status: "running",
  };
  lines.push(reply);
  await pause(pace.firstWords);
  reply.text = ANSWER;
  reply.status = "completed";
}

function conversationBody(id: string) {
  const group = groups.has(id);
  return {
    id,
    name: group ? `${BOT.name}, ${OTHER_BOT.name}` : BOT.name,
    botIds: group ? [BOT.id, OTHER_BOT.id] : [BOT.id],
    threadId: conversations.get(id)?.threadId ?? `thread-${id}`,
    active: true,
    lastMessageAt: null,
  };
}

async function answer(request: Request, path: string): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT.id]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (/\/agent\/[^/]+\/run$/.test(path)) {
    const body = (await request.json()) as { threadId: string; runId: string };
    for (const conversation of conversations.values())
      if (conversation.threadId === body.threadId) conversation.ran = true;
    return run(body.threadId, body.runId);
  }
  if (/\/agent\/[^/]+\/connect$/.test(path)) {
    // The thread's replay: nothing going in it, so nothing to stream once it has been read.
    const body = (await request.json()) as { threadId: string };
    return sse(async function* () {
      await pause(pace.join);
      await joinHeld;
      yield { type: "RUN_STARTED", threadId: body.threadId, runId: "replay" };
      yield {
        type: "MESSAGES_SNAPSHOT",
        messages: [
          { id: "earlier-asked", role: "user", content: EARLIER },
          { id: "earlier-answer", role: "assistant", content: EARLIER_ANSWER },
        ],
      };
      yield { type: "RUN_FINISHED", threadId: body.threadId, runId: "replay" };
      joinsReplayed += 1;
      for (const done of replayWaiters.splice(0)) done();
    });
  }
  await pause(pace.read);
  if (path === ROUTE_PATH && request.method === "POST") {
    const body = (await request.json()) as { botId?: string };
    if (!body.botId) await pause(pace.route);
    return json({
      botId: BOT.id,
      name: BOT.name,
      reason: "matched",
      fallback: false,
      viaMention: false,
    });
  }
  if (path === CONVERSATIONS_PATH && request.method === "POST") {
    const body = (await request.json()) as { group?: boolean };
    await pause(pace.create);
    await createHeld;
    if (refuseCreate)
      return Response.json(
        { status: 503, detail: "Conversations can't be made right now." },
        {
          status: 503,
          headers: { "content-type": "application/problem+json" },
        },
      );
    made += 1;
    const id = `conversation-${made}`;
    conversations.set(id, {
      threadId: `thread-${made}`,
      history: false,
      ran: false,
    });
    if (body.group) groups.set(id, []);
    return json({ conversation: conversationBody(id) }, 201);
  }
  if (/\/conversations\/[^/]+\/attachments$/.test(path)) {
    await pause(pace.upload);
    return json(
      {
        id: `attachment-${made}`,
        name: FILE_NAME,
        mimeType: "text/csv",
        sizeBytes: 64,
      },
      201,
    );
  }
  const groupRead = path.match(/\/conversations\/([^/]+)\/(members|messages)$/);
  const lines = groupRead ? groups.get(groupRead[1]) : undefined;
  if (groupRead && lines) {
    if (groupRead[2] === "members")
      return json({
        members: [
          ...[BOT, OTHER_BOT].map((bot) => ({
            kind: "bot",
            id: bot.id,
            name: bot.name,
          })),
          {
            kind: "person",
            id: "dana",
            name: "Dana Reyes",
            email: "dana.reyes@northwind.example",
            creator: true,
          },
        ],
        nextCursor: null,
      });
    if (request.method === "POST") {
      const body = (await request.json()) as { id: string; text: string };
      await pause(pace.groupSend);
      if (refuseGroupSend)
        return Response.json(
          { status: 503, detail: "Messages can't be sent right now." },
          {
            status: 503,
            headers: { "content-type": "application/problem+json" },
          },
        );
      lines.push(line(body.id, "person", null, body.text));
      void groupTurn(lines, body.id);
      return json({ id: body.id, queued: true }, 202);
    }
    return json({
      messages: lines.map((one) => ({ ...one })).reverse(),
      nextCursor: null,
    });
  }
  const conversation = path.match(/\/conversations\/([^/]+)$/);
  if (
    conversation &&
    (conversations.has(conversation[1]) || groups.has(conversation[1]))
  )
    return json({ conversation: conversationBody(conversation[1]) });
  if (path === CONVERSATIONS_PATH)
    return json({
      conversations: [...conversations.keys()].map((id) => ({
        ...conversationBody(id),
        summary: null,
        lastMessage: null,
        lastMessageBotId: null,
        createdAt: "2026-11-27T10:00:00.000Z",
        pinned: false,
        lastReadAt: null,
      })),
      nextCursor: null,
    });
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  const thread = path.match(/\/threads\/([^/]+)\/messages$/);
  if (thread) {
    const one = [...conversations.values()].find(
      (entry) => entry.threadId === decodeURIComponent(thread[1]),
    );
    return json({
      messages: [
        ...(one?.history
          ? [
              { id: "earlier-asked", role: "user", content: EARLIER },
              {
                id: "earlier-answer",
                role: "assistant",
                content: EARLIER_ANSWER,
              },
            ]
          : []),
        ...(one?.ran
          ? [
              { id: `${thread[1]}-asked`, role: "user", content: QUESTION },
              { id: `${thread[1]}-answer`, role: "assistant", content: ANSWER },
            ]
          : []),
      ],
    });
  }
  if (path === `${ORGANIZATION_PATH}/bots`)
    return json({ bots: [BOT, OTHER_BOT], nextCursor: null });
  if (path === `${ORGANIZATION_PATH}/bots/${BOT.id}`) return json({ bot: BOT });
  if (path === `${ORGANIZATION_PATH}/bots/${OTHER_BOT.id}`)
    return json({ bot: OTHER_BOT });
  if (/\/bots\/[^/]+\/grants$/.test(path)) return json(botGrantsBody());
  if (/\/bots\/[^/]+\/components$/.test(path))
    return json({ components: [], nextCursor: null });
  if (path === PREFERENCES_PATH) return json({});
  // What the signed-in gate decides on (`?gate=1`), counted: see `GATE_READS`.
  if (path === GATE_TERMS)
    return json({ current: null, accepted: null, acceptanceNeeded: false });
  if (GATE_READS.includes(path)) {
    gateAsked.push(path);
    if (path === GATE_AI)
      return json({
        ...getGetPersonalAiConnectionResponseMock(),
        required: false,
        uses: "personal",
      });
    return json({ ...getGetAccountDeletionResponseMock(), status: "none" });
  }
  if (path === `${ORGANIZATION_PATH}/shortened-tool-names`)
    return json({ names: {} });
  if (path === `${ORGANIZATION_PATH}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (path === `${ORGANIZATION_PATH}/people/me`)
    return json({
      person: personBody({
        id: "dana",
        name: "Dana Reyes",
        email: "dana.reyes@northwind.example",
        role: "admin",
      }),
      openbotVersion: "v1.2.12",
    });
  if (path === `${ORGANIZATION_PATH}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
    });
  return Response.json(
    { status: 404, detail: "Not found." },
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "first-message-thinking.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    external: ["maplibre-gl"],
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
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  return entry.text();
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
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

function sources(dir: string): string[] {
  return readdirSync(join(APP, "src", dir), { withFileTypes: true }).flatMap(
    (entry) =>
      entry.isDirectory()
        ? sources(join(dir, entry.name))
        : entry.name.endsWith(".tsx")
          ? [join(dir, entry.name)]
          : [],
  );
}

async function stylesheet(): Promise<string> {
  const classes = [
    ...sources("components"),
    "routes/_authed/_app/index.tsx",
    "routes/_authed/_app/start.$startId.tsx",
    "routes/_authed/_app/channel/new.tsx",
    "routes/_authed/_app/channel/$channelId.tsx",
    "routes/_authed/_app/group/$channelId.tsx",
  ].flatMap((file) =>
    readFileSync(join(APP, "src", file), "utf8").split(/[\s"'`{}]+/),
  );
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
  return compiler.build([...new Set(classes)]);
}

let port = 0;
let server: ReturnType<typeof Bun.serve> | undefined;
/** With OPENBOT_SEND_TIMINGS, every API request from Send: when it was asked and answered. */
let trace: string[] | null = null;
let traceFrom = 0;
const browsers = new Map<string, Browser>();
let script: string;
let css: string;

async function reply(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/screens.js")
    return new Response(script, {
      headers: { "content-type": "text/javascript" },
    });
  if (path === "/chunks/start.js")
    return new Response("export {};", {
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
    const into = trace;
    if (!into) return answer(request, path);
    const started = performance.now();
    const answered = await answer(request, path);
    into.push(
      `${Math.round(started - traceFrom)}-${Math.round(performance.now() - traceFrom)} ms ${request.method} ${path.replace(ORGANIZATION_PATH, "")}`,
    );
    return answered;
  }
  return new Response(
    `<!doctype html><html lang="en" class="${THEME}" style="color-scheme: ${THEME}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    { headers: { "content-type": "text/html" } },
  );
}

beforeAll(async () => {
  if (!asked) return;
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    fetch: reply,
  });
  port = server.port ?? 0;
  [script, css] = await Promise.all([bundle(), stylesheet()]);
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 180_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  server?.stop(true);
}, 30_000);

async function open(
  engine: string,
  path: string,
  /** Done to the page before it loads: its clock installed, say. */
  before?: (page: Page) => Promise<void>,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 860 },
    colorScheme: THEME,
  });
  await before?.(page);
  page.on("pageerror", (error) => console.error(error));
  if (timings)
    page.on("console", (message) => {
      if (message.text().startsWith("PERF")) console.log(message.text());
    });
  await page.goto(`http://127.0.0.1:${port}${path}`);
  await page.getByRole("textbox", { name: "Message" }).waitFor();
  return page;
}

/**
 * From the Enter that sends, read before every frame: when the message's words were first in the
 * transcript, when "Thinking" was, and when the Bot's first words were. Read with a
 * `MutationObserver` too, so the page's own work is timed and not the browser's wait for a frame.
 */
async function watch(page: Page) {
  await page.evaluate(
    ({ question, firstWord }) => {
      const w = window as unknown as Record<string, number | null>;
      w.sentAt = null;
      w.messageAt = null;
      w.thinkingAt = null;
      w.wordsAt = null;
      const look = () => {
        if (w.sentAt === null) return;
        const now = performance.now();
        const transcripts = [
          ...document.querySelectorAll(
            '[role="log"], [data-transcript-column]',
          ),
        ];
        if (
          w.messageAt === null &&
          transcripts.some((log) => log.textContent?.includes(question))
        )
          w.messageAt = now;
        if (
          w.thinkingAt === null &&
          [...document.querySelectorAll('[role="status"]')].some(
            (status) =>
              status.textContent?.trim() === "Thinking" &&
              status.getClientRects().length > 0,
          )
        )
          w.thinkingAt = now;
        if (
          w.wordsAt === null &&
          transcripts.some((log) => log.textContent?.includes(firstWord))
        )
          w.wordsAt = now;
      };
      new MutationObserver(look).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
      const frame = () => {
        look();
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      document.addEventListener(
        "keydown",
        (event) => {
          if (event.key === "Enter" && w.sentAt === null)
            w.sentAt = performance.now();
        },
        { capture: true },
      );
    },
    { question: QUESTION, firstWord: FIRST_WORD },
  );
}

async function times(page: Page) {
  await page.waitForFunction(
    () => (window as unknown as { wordsAt: number | null }).wordsAt !== null,
    undefined,
    { timeout: 30_000 },
  );
  return page.evaluate(() => {
    const w = window as unknown as Record<string, number>;
    const since = (at: number | null) =>
      at === null ? null : Math.round(at - w.sentAt);
    return {
      message: since(w.messageAt),
      thinking: since(w.thinkingAt),
      words: since(w.wordsAt),
    };
  });
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}-${THEME}.png`) });
}

type Case = {
  name: string;
  path: string;
  /** Done before the message is typed: a file attached, the join let finish. */
  before?: (page: Page) => Promise<void>;
  /** Sent while the conversation is still joining its thread. */
  duringJoin?: boolean;
};

const CASES: Case[] = [
  { name: "a new conversation from home, OpenBot picks the Bot", path: "/" },
  {
    name: "a new conversation with a Bot chosen",
    path: `/channel/new?agent=${BOT.id}`,
  },
  {
    name: "a new conversation from home with a file attached",
    path: "/",
    before: async (page) => {
      await page
        .locator('input[type="file"]')
        .first()
        .setInputFiles({
          name: FILE_NAME,
          mimeType: "text/csv",
          buffer: Buffer.from("day,high\nmon,4.2\n"),
        });
      await page.getByText(FILE_NAME).first().waitFor();
    },
  },
  {
    name: "a message in a conversation just opened",
    path: "/channel/existing",
    duringJoin: true,
    before: async (page) => {
      await page.getByText(EARLIER_ANSWER).first().waitFor();
    },
  },
  {
    name: "a message in a conversation open a while",
    path: "/channel/existing",
    before: async (page) => {
      await page.getByText(EARLIER_ANSWER).first().waitFor();
      // Once the join has replayed the thread: asked of the server, which knows.
      await aJoinReplayed();
    },
  },
  {
    name: "a message in a group",
    path: "/group/existing-group",
    before: async (page) => {
      await page.getByText(EARLIER_ANSWER).first().waitFor();
    },
  },
];

describe.skipIf(!asked)("Send paints at once", () => {
  for (const engine of engines)
    for (const one of CASES)
      test(`${one.name}: the message and "Thinking" within ${SHOWN_WITHIN_MS} ms, in ${engine}`, async () => {
        reset();
        let releaseJoin = () => {};
        if (one.duringJoin)
          joinHeld = new Promise((done) => {
            releaseJoin = done;
          });
        const page = await open(engine, one.path);
        try {
          await still(page);
          await one.before?.(page);
          const box = page.getByRole("textbox", { name: "Message" });
          await box.click();
          await page.keyboard.type(QUESTION);
          await watch(page);
          if (timings) {
            trace = [];
            traceFrom = performance.now();
          }
          const joinedBefore = joinsReplayed;
          await page.keyboard.press("Enter");
          // Sent while the conversation was still joining: the case this is about.
          if (one.duringJoin) expect(joinedBefore).toBe(0);
          // Sent: the join may finish now, as it would on its own a moment later.
          releaseJoin();
          const slug = one.name.toLowerCase().replaceAll(/[^a-z]+/g, "-");
          // What shows 300 ms after Send, while every answer is still held: a moment is the point.
          if (shots) await page.waitForTimeout(300);
          await shoot(page, `send-paints-${slug}-sent-${engine}`);
          const seen = await times(page);
          await page.getByText(ANSWER).first().waitFor();
          await shoot(page, `send-paints-${slug}-answered-${engine}`);
          if (timings) {
            console.log(
              `TIMING ${engine} | ${one.name} | message ${seen.message} ms | Thinking ${seen.thinking} ms | first words ${seen.words} ms`,
            );
            console.log(
              (trace ?? [])
                .filter((entry) => !entry.includes("/activity"))
                .map((entry) => `  ${entry}`)
                .join("\n"),
            );
            trace = null;
          }
          expect(seen.message).not.toBeNull();
          expect(seen.thinking).not.toBeNull();
          expect(seen.message ?? Infinity).toBeLessThanOrEqual(SHOWN_WITHIN_MS);
          expect(seen.thinking ?? Infinity).toBeLessThanOrEqual(
            SHOWN_WITHIN_MS,
          );
        } finally {
          releaseJoin();
          await page.close();
        }
      }, 60_000);

  /*
   * SENT FROM HOME AFTER THE APP SAT QUIET, THROUGH THE SIGNED-IN GATE. Reported from OpenBot Cloud
   * on an iPhone home-screen app (25 Dec 2026): many times the box emptied on Send and the message
   * and "Thinking" came 1 to 2 seconds later; sometimes at once. Home opens the conversation's
   * placeholder to draw the message, and that move runs the app's signed-in gate again
   * (`_authed`'s `beforeLoad`), which decides from the terms, the AI connection and an account being
   * deleted. No screen holds those, so five quiet minutes later TanStack Query had dropped them
   * (`gcTime`) and the gate asked the server for all of them before the message could be drawn. On a
   * phone woken from the background it is the same: the five minutes' timers run as it wakes.
   *
   * The page's clock is run on past five minutes with the person's words in the box, as their phone
   * would, and the gate must decide from what it already knew: the message and "Thinking" within
   * `SHOWN_WITHIN_MS`, under the server's 500 ms read, and nothing only a write reads again
   * (`GATE_READS`) asked. No screenshot: under the page's installed clock a message's fade-in is
   * held, before this fix and after, so it would show an empty conversation that isn't there.
   */
  for (const engine of engines)
    test(`sent from home after five quiet minutes, the gate waits for nothing and the message and "Thinking" are up within ${SHOWN_WITHIN_MS} ms, in ${engine}`, async () => {
      reset();
      const page = await open(engine, "/?gate=1", (one) => one.clock.install());
      try {
        await still(page);
        // The gate read what it decides on as the app opened.
        expect(gateAsked.length).toBeGreaterThan(0);
        const box = page.getByRole("textbox", { name: "Message" });
        await box.click();
        await page.keyboard.type(QUESTION);
        // Six minutes on the page's clock, each timer due in them run once: TanStack Query's
        // five-minute drop of what no screen holds among them.
        await page.clock.fastForward("06:00");
        await still(page);
        const askedBefore = gateAsked.length;
        await watch(page);
        await page.keyboard.press("Enter");
        await page.waitForURL(/\/start\//, { waitUntil: "commit" });
        const seen = await times(page);
        if (timings)
          console.log(
            `TIMING ${engine} | sent from home after five quiet minutes | message ${seen.message} ms | Thinking ${seen.thinking} ms | first words ${seen.words} ms`,
          );
        expect(gateAsked.slice(askedBefore)).toEqual([]);
        expect(seen.message ?? Infinity).toBeLessThanOrEqual(SHOWN_WITHIN_MS);
        expect(seen.thinking ?? Infinity).toBeLessThanOrEqual(SHOWN_WITHIN_MS);
      } finally {
        await page.close();
      }
    }, 60_000);

  /*
   * Drawn at once is not claimed as sent. A conversation that can't be made sends the person back to
   * home's box with their words in it and why under it, in the app's notice, as every send that
   * failed is said (it was red text with nothing to press); Try again makes it.
   */
  for (const engine of engines)
    test(`a new conversation that can't be made keeps the words and says why, and Try again starts it, in ${engine}`, async () => {
      reset();
      refuseCreate = true;
      const page = await open(engine, "/");
      try {
        const box = page.getByRole("textbox", { name: "Message" });
        await box.fill(QUESTION);
        await page.keyboard.press("Enter");
        // The message is up at once, behind its placeholder, while the conversation is made.
        await page.waitForURL(/\/start\//, { waitUntil: "commit" });
        await page.getByText(QUESTION).first().waitFor();
        await shoot(page, `send-paints-create-refused-1-sent-${engine}`);
        await page.waitForURL((url) => url.pathname === "/");
        // Said as every send that failed is: the app's notice, with the server's reason and Try again.
        const ended = page.getByRole("group", { name: "How the turn ended" });
        await ended
          .getByRole("alert")
          .filter({ hasText: "Conversations can't be made right now." })
          .waitFor();
        await expectSettled(() => box.innerText()).toBe(QUESTION);
        await shoot(page, `send-paints-create-refused-2-refused-${engine}`);
        refuseCreate = false;
        await ended.getByRole("button", { name: "Try again" }).click();
        await page.waitForURL(/\/channel\/conversation-/);
        await page.getByText(ANSWER).first().waitFor({ timeout: 30_000 });
        await shoot(page, `send-paints-create-refused-3-retried-${engine}`);
      } finally {
        await page.close();
      }
    }, 60_000);

  /*
   * TYPING GOES ON WHILE THE CONVERSATION IS MADE. Sent from home, the placeholder (`/start/$startId`)
   * stands in for the conversation while OpenBot picks the Bot and makes it; sent from a new
   * conversation, that screen stays up for the same moment. Its box used to be switched off on the
   * placeholder (anything typed there was lost) and, on a new conversation, to drop what was typed
   * with the screen. Now the caret stays in the box, as ChatGPT keeps it, and what is typed and
   * attached there is in the conversation's box once it opens, unsent until the person sends it.
   */
  const FOLLOW_UP = "Also the tide at Dover";
  const startingFrom = [
    { name: "home", path: "/", placeholder: true },
    { name: "a new conversation", path: "/channel/new", placeholder: false },
  ];
  for (const engine of engines)
    for (const from of startingFrom)
      test(`sent from ${from.name}, what is typed and attached while the conversation is made is in its box, unsent, in ${engine}`, async () => {
        reset();
        const page = await open(engine, from.path);
        const slug = from.name.replaceAll(" ", "-");
        try {
          await still(page);
          const box = () => page.getByRole("textbox", { name: "Message" });
          const madeBefore = made;
          await box().click();
          await page.keyboard.type(QUESTION);
          await page.keyboard.press("Enter");
          if (from.placeholder) {
            await page.waitForURL(/\/start\//, { waitUntil: "commit" });
            await page.getByText(QUESTION).first().waitFor();
          } else {
            await page.getByText(QUESTION).first().waitFor();
          }
          // No click: the caret came with the message, so typing simply carries on.
          await page.keyboard.type(FOLLOW_UP);
          // clock: a look for something that may not come, so it stops looking after this long.
          await page
            .locator('input[type="file"]')
            .first()
            .setInputFiles(
              {
                name: FILE_NAME,
                mimeType: "text/csv",
                buffer: Buffer.from("day,high\nmon,4.2\n"),
              },
              { timeout: 2_000 },
            )
            // A box that takes no files has no input to set; the strip is asserted below.
            .catch(() => undefined);
          await shoot(page, `keep-typing-${slug}-1-while-made-${engine}`);
          // Still being made: the Bot has not been picked yet.
          expect(made).toBe(madeBefore);
          if (from.placeholder) expect(page.url()).toContain("/start/");
          await expectSettled(async () =>
            (await box().innerText()).trim(),
          ).toBe(FOLLOW_UP);
          await page.locator("form").getByText(FILE_NAME).waitFor();

          await page.waitForURL(/\/channel\/conversation-/);
          // In the conversation's box, with the file, and the caret still there.
          await page.waitForFunction(
            (words) =>
              [...document.querySelectorAll('[role="textbox"]')].some(
                (one) => one.textContent?.trim() === words,
              ),
            FOLLOW_UP,
          );
          await page.locator("form").getByText(FILE_NAME).waitFor();
          expect(
            await box().evaluate(
              (element) =>
                element === document.activeElement ||
                element.contains(document.activeElement),
            ),
          ).toBe(true);
          // The first message is answered, and the follow-up waits in the box: nothing sent it.
          const column = page.locator('[role="log"], [data-transcript-column]');
          await column.getByText(ANSWER).first().waitFor({ timeout: 30_000 });
          await shoot(page, `keep-typing-${slug}-2-opened-${engine}`);
          await expectSettled(() => column.getByText(FOLLOW_UP).count()).toBe(
            0,
          );
          await expectSettled(async () =>
            (await box().innerText()).trim(),
          ).toBe(FOLLOW_UP);
          /*
           * Sent when the person sends it, once its file is up: until then Send is off and Enter does
           * nothing. The file waits its turn behind the opening screen's reads, so it is often still
           * going up when the answer is in. Pressed then, nothing was sent, and the test waited 30 s
           * for it, twice over with its retry: up to 2.4 minutes of this file on CI (#4313, #4466).
           */
          await expectSettled(() =>
            page.getByRole("button", { name: "Send message" }).isEnabled(),
          ).toBe(true);
          await page.keyboard.press("Enter");
          await column.getByText(FOLLOW_UP).first().waitFor();
        } finally {
          await page.close();
        }
      }, 60_000);

  /*
   * NO LOADING BAR AT THE TOP; THE BOT FILLS IN WHEN IT IS KNOWN. Sent from home with nobody named,
   * the conversation's screen is up at once with the message and "Thinking" in the thread, and its
   * top is empty: the header says nothing and nothing pulses where the Bot's intro goes. It used to
   * say "Picking a Bot" over a pulsing outline of a Bot until the conversation was made, which a
   * dogfooder named as what made a task feel slow to get going. ChatGPT, Claude and Gemini show the
   * message and their working state in the thread, with no loading bar. Once OpenBot has picked the
   * Bot, and while the conversation is still being made (held here), the Bot's name is in the header
   * and its intro above the message, and the message has not moved.
   */
  for (const engine of engines)
    test(`sent from home, nothing loads at the top, and the Bot fills in once picked without moving the message, in ${engine}`, async () => {
      reset();
      const madeBefore = made;
      let releaseCreate = () => {};
      createHeld = new Promise((done) => {
        releaseCreate = done;
      });
      // Drawn as the default skin draws Bots, with the conversation's intro above the message.
      const page = await open(engine, "/?look=orb");
      try {
        // Without the sent message's short rise, so any move the frames see is the layout moving.
        await page.emulateMedia({ reducedMotion: "reduce" });
        await still(page);
        const box = page.getByRole("textbox", { name: "Message" });
        await box.click();
        await page.keyboard.type(QUESTION);
        await watch(page);
        // Every frame from Send until the Bot's name is in the header: anything at the top that says
        // it is loading (words in the header, a pulsing shape), and where the message stands.
        await page.evaluate(
          ({ question, botName }) => {
            const w = window as unknown as {
              sentAt: number | null;
              topLoading: string[];
              messageTops: number[];
              botAt: number | null;
              framesSinceBot: number;
            };
            w.topLoading = [];
            w.messageTops = [];
            w.botAt = null;
            w.framesSinceBot = 0;
            const shown = (element: Element) =>
              element.getClientRects().length > 0 &&
              getComputedStyle(element).visibility !== "hidden";
            const frame = () => {
              if (w.sentAt !== null && w.botAt === null) {
                const header = document.querySelector(
                  '[data-slot="conversation-header"]',
                );
                const said = (header as HTMLElement | null)?.innerText.trim();
                if (said?.includes(botName)) w.botAt = performance.now();
                else {
                  if (said) w.topLoading.push(`header: ${said}`);
                  const pulsing = [
                    ...document.querySelectorAll('[data-slot="skeleton"]'),
                  ].filter(
                    (one) =>
                      shown(one) &&
                      !one.closest('[data-slot="sidebar"]') &&
                      !one.closest("form"),
                  );
                  if (pulsing.length)
                    w.topLoading.push(`${pulsing.length} loading shapes`);
                }
              }
              // Where the message stands, on every frame of the placeholder, the Bot's arrival too.
              if (
                w.sentAt !== null &&
                location.pathname.startsWith("/start/")
              ) {
                const log = document.querySelector("[data-transcript-column]");
                const words = [...(log?.querySelectorAll("p, div") ?? [])]
                  .reverse()
                  .find((one) => one.textContent?.trim() === question);
                if (words) {
                  w.messageTops.push(words.getBoundingClientRect().top);
                  if (w.botAt !== null) w.framesSinceBot += 1;
                }
              }
              requestAnimationFrame(frame);
            };
            requestAnimationFrame(frame);
          },
          { question: QUESTION, botName: BOT.name },
        );
        await page.keyboard.press("Enter");
        await page.waitForURL(/\/start\//, { waitUntil: "commit" });
        // OpenBot picks the Bot; the conversation is still being made.
        await page.waitForFunction(
          () => (window as unknown as { botAt: number | null }).botAt !== null,
          undefined,
          { timeout: 15_000 },
        );
        await page.getByRole("heading", { name: BOT.name }).waitFor();
        // A dozen frames with the Bot in: its intro has faded in, and the message is where it lands.
        await page.waitForFunction(
          () =>
            (window as unknown as { framesSinceBot: number }).framesSinceBot >=
            12,
        );
        await shoot(page, `bot-fills-in-1-picked-${engine}`);
        expect(made).toBe(madeBefore);
        expect(page.url()).toContain("/start/");
        const seen = await page.evaluate(() => {
          const w = window as unknown as {
            sentAt: number;
            messageAt: number | null;
            thinkingAt: number | null;
            topLoading: string[];
            messageTops: number[];
          };
          return {
            message: w.messageAt === null ? null : w.messageAt - w.sentAt,
            thinking: w.thinkingAt === null ? null : w.thinkingAt - w.sentAt,
            topLoading: [...new Set(w.topLoading)],
            messageTops: w.messageTops,
          };
        });
        const moved =
          Math.max(...seen.messageTops) - Math.min(...seen.messageTops);
        // The thread is up at once, with nothing loading at its top.
        expect(seen.message ?? Infinity).toBeLessThanOrEqual(SHOWN_WITHIN_MS);
        expect(seen.thinking ?? Infinity).toBeLessThanOrEqual(SHOWN_WITHIN_MS);
        expect(seen.topLoading).toEqual([]);
        // The message stood still from its first frame to the Bot coming in above it.
        expect(seen.messageTops.length).toBeGreaterThan(0);
        // Within a pixel: a half-pixel hairline rounds differently between engines.
        // On a failure, where it stood, frame by frame.
        expect(moved <= 1 ? [] : [...new Set(seen.messageTops)]).toEqual([]);
        releaseCreate();
        await page.waitForURL(/\/channel\/conversation-/);
        await page
          .locator("[data-transcript-column]")
          .getByText(ANSWER)
          .first()
          .waitFor({ timeout: 30_000 });
        await shoot(page, `bot-fills-in-2-answered-${engine}`);
      } finally {
        releaseCreate();
        await page.close();
      }
    }, 60_000);

  /*
   * A group message the server refuses is drawn while it goes, then taken off: nothing stays on
   * screen as if the Bots had it. Its words go back in the box with why above it, and Send again
   * sends it.
   */
  for (const engine of engines)
    test(`a group message the server refuses goes back in the box with why, and Send again sends it, in ${engine}`, async () => {
      reset();
      refuseGroupSend = true;
      const page = await open(engine, "/group/existing-group");
      try {
        await page.getByText(EARLIER_ANSWER).first().waitFor();
        const box = page.getByRole("textbox", { name: "Message" });
        await box.click();
        await page.keyboard.type(QUESTION);
        // Whether the line is ever in the transcript while the send goes.
        await page.evaluate((question) => {
          const w = window as unknown as { lineSeen: boolean };
          w.lineSeen = false;
          new MutationObserver(() => {
            if (
              document
                .querySelector("[data-transcript-column]")
                ?.textContent?.includes(question)
            )
              w.lineSeen = true;
          }).observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
          });
        }, QUESTION);
        const boxElement = await box.elementHandle();
        await page.keyboard.press("Enter");
        // The box empties as the message goes.
        await page.waitForFunction(
          (element) => element?.textContent?.trim() === "",
          boxElement,
        );
        await shoot(page, `send-paints-group-refused-1-sent-${engine}`);
        const column = page.locator("[data-transcript-column]");
        await page
          .getByRole("alert")
          .filter({ hasText: "Messages can't be sent right now." })
          .waitFor();
        await shoot(page, `send-paints-group-refused-2-refused-${engine}`);
        const drawnWhileSent = await page.evaluate(
          () => (window as unknown as { lineSeen: boolean }).lineSeen,
        );
        await expectSettled(() => column.getByText(QUESTION).count()).toBe(0);
        await expectSettled(() => box.innerText()).toBe(QUESTION);
        refuseGroupSend = false;
        await box.click();
        await page.keyboard.press("Enter");
        await column.getByText(ANSWER).waitFor({ timeout: 30_000 });
        await shoot(page, `send-paints-group-refused-3-retried-${engine}`);
        await expectSettled(() => column.getByText(QUESTION).count()).toBe(1);
        // Drawn while it went, before the refusal took it off.
        expect(drawnWhileSent).toBe(true);
      } finally {
        await page.close();
      }
    }, 60_000);
});
