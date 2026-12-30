import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotDelegationResponseMock } from "@/lib/api/generated/agents/agents.msw";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { ORGANIZATION_ACCESS_REMOVED } from "@/components/channels/add-model-key-link";
import {
  TURN_ORIGIN_ACTIVITY,
  turnOriginMessageId,
} from "@openbot/shared/turn-origin";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { storedPage } from "./stored-thread";
// A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts).
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A refused turn keeps its place in the conversation, and its way on goes once a later turn got
 * past it, in a real browser, live and after a reload.
 *
 * FOUND ON STAGING IN THE KEY LOOP, 14 DEC 2026 (build staging-20261214-131). The organization's
 * key was deleted. "Reply with the word again." failed before its run started (the backend couldn't
 * start the turn): the message stayed on screen and its words went back in the box. Sent again, it
 * was refused ("OpenBot's access to this organization was removed. Sign in again to restore it."),
 * and the server kept the refusal with `afterMessageId` naming the first, failed copy, which never
 * reached the thread. Sign in again (a whole page load) restored access, and "Reply with the word
 * restored." was answered. But the refused message and its card, Sign in again still on it, sat at
 * the bottom of the conversation, below the later working turn, after every reload.
 *
 * The real conversation in the app's frame (run-ended-unheard.fixture.tsx) with the runtime client
 * the app uses, over the Intelligence transport, against a server on this machine that behaves as
 * OpenBot's does: a run refused by the gate is kept as a refused turn from the run's own body, the
 * messages before the person's newest one named newest first (`afterMessageIds`, as the backend's
 * `refusedRunMessage` names them); a run that goes keeps the body's messages the thread doesn't
 * have yet, as Intelligence does, and its reply; and joining the thread replays every run.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/refused-turn-order-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each step is saved as refused-turn-order-<step>-<engine>-<theme>-<width>.png.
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
const ORGANIZATION = "/api/v2/organizations/default";
const BOT_ID = "general-assistant";
const CONVERSATION = "launch-conversation";
const THREAD = "launch-thread";
const TOPIC = `thread:${THREAD}`;
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;

const READY = "Reply with the word ready.";
const AGAIN = "Reply with the word again.";
const RESTORED = "Reply with the word restored.";
const LONG = "Send the plan to the team, then tell me how it went.";
/** What a turn cut off part way had said by then. */
const PART = "I have the plan, and so far";
/** What the Bot answers each message with. */
const ANSWERS: Record<string, string> = {
  [READY]: "Ready",
  [RESTORED]: "Restored",
};

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};
const DELEGATION = { ...getGetBotDelegationResponseMock(), botId: BOT_ID };

/** How the next run is answered. */
type Mode = "answers" | "not-started" | "access-removed";

type Said = { id: string; role: string; content?: unknown };
type Run = { id: string; events: unknown[]; over: boolean };
type Send = (name: string, payload: unknown) => void;

type Kept = {
  id: string;
  botId: string;
  threadId: string;
  afterMessageId: string | null;
  afterMessageIds: string[];
  beforeMessageIds?: string[];
  message: { id: string | null; text: string } | null;
  initiator: string;
  code: string;
  detail: string;
  model: null;
  createdAt: string;
};

let mode: Mode = "answers";
/** Whether the server reads a long conversation a page at a time, as every current one does. */
let paged = false;
/** Whether the server says what came after a refused turn (`beforeMessageIds`); an older one doesn't. */
let saysSince = true;
/** When the conversation was last spoken in, once a test has something said while the page is open. */
let spokenAt: string | null = null;
/**
 * The app's styles, served with the page as the app's build serves them. Added only once the page is
 * up, nothing scrolls while the conversation opens, and it reads itself back to its first message.
 */
let servedStyles = "";
/** The server's own record of each run in the thread (bot_runs): what it answered and left. */
let recorded: { asked: string | null; last: string; at: string }[] = [];
let thread: Said[] = [];
let runs: Run[] = [];
let current: Run | null = null;
let refused: Kept[] = [];
let listeners = new Set<Send>();
let tokens = new Set<string>();
let seq = 0;
let minted = 0;
let origin = "";

/**
 * The ids the server's run records give for what came before `at`, newest run first: each run's
 * last message, then the person's message it answered (refused-turns.ts, from bot_runs).
 */
function ranBefore(at: string): string[] {
  return recorded
    .filter((run) => run.at < at)
    .reverse()
    .flatMap((run) => (run.asked ? [run.last, run.asked] : [run.last]));
}

/**
 * The ids the records give for what came after `at`: of the first five runs since, oldest first, the
 * person's message each answered, then its last message.
 */
function ranSince(at: string): string[] {
  return recorded
    .filter((run) => run.at >= at)
    .slice(0, 5)
    .flatMap((run) => (run.asked ? [run.asked, run.last] : [run.last]));
}

/** A refused turn as listRefusedTurns serves it: what was kept, then what the runs around it give. */
function served(turn: Kept): Kept {
  const ids = [
    ...new Set([...turn.afterMessageIds, ...ranBefore(turn.createdAt)]),
  ];
  return {
    ...turn,
    afterMessageId: turn.afterMessageId ?? ids[0] ?? null,
    afterMessageIds: ids.slice(0, 50),
    ...(saysSince ? { beforeMessageIds: ranSince(turn.createdAt) } : {}),
  };
}

/** A routine's turn refused at admission, kept as turn-admission.ts keeps one: no browser body. */
function refuseRoutine(text: string, detail: string) {
  const at = new Date().toISOString();
  const before = ranBefore(at);
  refused.push({
    id: `refused-${refused.length + 1}`,
    botId: BOT_ID,
    threadId: THREAD,
    afterMessageId: before[0] ?? null,
    afterMessageIds: before,
    message: { id: null, text },
    initiator: "routine",
    code: "MODEL_NOT_ALLOWED",
    detail,
    model: null,
    createdAt: at,
  });
}

/**
 * A turn kept before refused turns named every message they came after: one anchor, a message that
 * never reached the thread (its own run failed before it started).
 */
function keepOldRow(text: string, detail: string) {
  refused.push({
    id: `refused-${refused.length + 1}`,
    botId: BOT_ID,
    threadId: THREAD,
    afterMessageId: "never-reached-the-thread",
    afterMessageIds: ["never-reached-the-thread"],
    message: { id: `old-${refused.length + 1}`, text },
    initiator: "person",
    code: "ORGANIZATION_UNAVAILABLE",
    detail,
    model: null,
    createdAt: new Date().toISOString(),
  });
}

/**
 * A turn that was answering when its server went away, and that the server then kept as refused: its
 * run is in the thread and on record like any other, with the person's message and what it had done,
 * and the refusal names that message among those the thread's runs had by then (`served`).
 */
function cutOffTurn(kept: { code: string; detail: string }, usedTool: boolean) {
  const id = "cut-off-run";
  const person: Said = { id: "long-ask", role: "user", content: LONG };
  const one: Run = { id, events: [], over: true };
  const messageId = `reply-${id}`;
  runs.push(one);
  current = one;
  recorded.push({
    asked: person.id,
    last: messageId,
    at: new Date(Date.now() - 60_000).toISOString(),
  });
  thread.push(person);
  emit(one, {
    type: "RUN_STARTED",
    input: { threadId: THREAD, runId: id, messages: [person] },
  });
  if (usedTool) {
    const call = { toolCallId: "call-send" };
    const name = "SLACK_SEND_DIRECT_MESSAGE";
    const args = JSON.stringify({ to: "@ana", text: "The plan" });
    thread.push(
      {
        id: "sending",
        role: "assistant",
        content: "",
        toolCalls: [{ id: call.toolCallId, name, args }],
      } as Said,
      { id: "sent", role: "tool", content: "Sent.", ...call } as Said,
    );
    emit(one, {
      type: "TOOL_CALL_START",
      toolCallName: name,
      parentMessageId: "sending",
      ...call,
    });
    emit(one, { type: "TOOL_CALL_ARGS", delta: args, ...call });
    emit(one, { type: "TOOL_CALL_END", ...call });
    emit(one, {
      type: "TOOL_CALL_RESULT",
      messageId: "sent",
      content: "Sent.",
      ...call,
    });
  }
  thread.push({ id: messageId, role: "assistant", content: PART });
  emit(one, { type: "TEXT_MESSAGE_START", messageId, role: "assistant" });
  emit(one, { type: "TEXT_MESSAGE_CONTENT", messageId, delta: PART });
  // No app sent the refused try: the server's own record of the runs is all that places it.
  refused.push({
    id: `refused-${refused.length + 1}`,
    botId: BOT_ID,
    threadId: THREAD,
    afterMessageId: null,
    afterMessageIds: [],
    message: { id: person.id, text: LONG },
    initiator: "person",
    model: null,
    createdAt: new Date().toISOString(),
    ...kept,
  });
}

function reset() {
  mode = "answers";
  paged = false;
  saysSince = true;
  spokenAt = null;
  servedStyles = "";
  recorded = [];
  thread = [];
  runs = [];
  current = null;
  refused = [];
  listeners = new Set();
  tokens = new Set();
}

const json = (body: unknown, status = 200, type = "application/json") =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": type, "cache-control": "private, no-store" },
  });

/** A fresh join token, as the runtime hands one out on every run, connect and join-token ask. */
function credentials() {
  minted += 1;
  const joinToken = `join-token-${minted}`;
  tokens.add(joinToken);
  return {
    threadId: THREAD,
    runId: current && !current.over ? current.id : null,
    joinToken,
    realtime: {
      clientUrl: `${origin.replace("http", "ws")}/client`,
      topic: TOPIC,
    },
  };
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      part && typeof part === "object" && "text" in part
        ? String(part.text)
        : "",
    )
    .join("\n");
}

function emit(run: Run, fields: Record<string, unknown>) {
  seq += 1;
  const event = {
    ...fields,
    threadId: THREAD,
    thread_id: THREAD,
    runId: run.id,
    run_id: run.id,
    metadata: { cpki_event_id: `event-${seq}`, cpki_event_seq: seq },
  };
  run.events.push(event);
  if (current === run) for (const send of listeners) send("ag_ui_event", event);
}

/** A run asked for, answered as `mode` has it. */
function run(input: { runId: string; messages: Said[] }): Response {
  const messages = Array.isArray(input.messages) ? input.messages : [];
  if (mode === "not-started")
    // The backend refusing with no sentence for the person: "couldn't start this turn".
    return json({ error: "Forbidden" }, 403);
  if (mode === "access-removed") {
    // As the backend's gate keeps a refused browser run (channels/refused-turns.ts).
    const at = messages.findLastIndex((message) => message.role === "user");
    const said = messages[at];
    const before = messages
      .slice(0, Math.max(at, 0))
      .map((message) => message.id)
      .reverse()
      .slice(0, 50);
    refused.push({
      id: `refused-${refused.length + 1}`,
      botId: BOT_ID,
      threadId: THREAD,
      afterMessageId: before[0] ?? null,
      afterMessageIds: before,
      message: said ? { id: said.id, text: textOf(said.content) } : null,
      initiator: "person",
      code: "ORGANIZATION_UNAVAILABLE",
      detail: ORGANIZATION_ACCESS_REMOVED,
      model: null,
      createdAt: new Date().toISOString(),
    });
    return json(
      {
        type: "https://open.bot/errors/organization-unavailable",
        title: "OpenBot's access to this organization was removed.",
        status: 403,
        detail: ORGANIZATION_ACCESS_REMOVED,
        code: "ORGANIZATION_UNAVAILABLE",
        category: "permission",
        retryable: false,
        requestId: "req_2b7e0c1d-5f4a-4c3b-9e8d-7a6b5c4d3e2f",
        traceId: "6a1f0e2d3c4b5a69788796a5b4c3d2e1",
        error: ORGANIZATION_ACCESS_REMOVED,
      },
      403,
      "application/problem+json",
    );
  }
  // The history a long conversation's page left out, put back in front as the server does before the
  // run is kept, so a join's replay of it begins where the conversation does.
  const carried = paged
    ? thread.findIndex((message) => message.id === messages[0]?.id)
    : 0;
  const ranOn = [...thread.slice(0, Math.max(0, carried)), ...messages];
  // Intelligence keeps what the body holds that the thread doesn't, then the reply.
  const known = new Set(thread.map((message) => message.id));
  for (const message of messages)
    if (!known.has(message.id) && message.role !== "system")
      thread.push(message);
  const person = messages.findLast((message) => message.role === "user");
  const answered = ANSWERS[textOf(person?.content)] ?? "Done";
  const one: Run = { id: input.runId, events: [], over: false };
  runs.push(one);
  current = one;
  const messageId = `reply-${one.id}`;
  // As the backend's run record keeps it: the person's message it answered, and its last message.
  recorded.push({
    asked: person?.id ?? null,
    last: messageId,
    at: new Date().toISOString(),
  });
  thread.push({ id: messageId, role: "assistant", content: answered });
  // Only what the run was sent, when the history is read a page at a time: never the whole thread.
  const snapshot = paged ? null : [...thread];
  setTimeout(() => {
    emit(one, {
      type: "RUN_STARTED",
      input: { threadId: THREAD, runId: one.id, messages: ranOn },
    });
    emit(one, { type: "TEXT_MESSAGE_START", messageId, role: "assistant" });
    emit(one, { type: "TEXT_MESSAGE_CONTENT", messageId, delta: answered });
    emit(one, { type: "TEXT_MESSAGE_END", messageId });
    if (snapshot) emit(one, { type: "MESSAGES_SNAPSHOT", messages: snapshot });
    emit(one, { type: "RUN_FINISHED" });
    one.over = true;
    for (const send of listeners)
      send("stream_idle", { latestEventId: `event-${seq}` });
    listeners.clear();
  }, 150);
  return json(credentials());
}

/** A join of the thread: every run replayed on a connect, the run going on a run's own stream. */
function joined(send: Send, params: Record<string, unknown>) {
  if (params.stream_mode === "run" && current) {
    for (const event of current.events) send("ag_ui_event", event);
    if (current.over) send("stream_idle", { latestEventId: `event-${seq}` });
    else listeners.add(send);
    return;
  }
  for (const one of runs)
    for (const event of one.events) send("ag_ui_event", event);
  send("replay_complete", { latestEventId: seq ? `event-${seq}` : null });
  send("stream_idle", { latestEventId: seq ? `event-${seq}` : null });
}

/** What the server answers at the API's and the runtime's addresses. */
async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "intelligence",
      intelligence: { wsUrl: `${origin.replace("http", "ws")}/client` },
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) {
    if (runs.length === 0) return new Response(null, { status: 204 });
    return json(credentials());
  }
  if (path.endsWith("/run")) return run(await request.json());
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
  if (path === `${BOT_PATH}/delegation`) return json(DELEGATION);
  if (path === BOT_PATH) return json({ bot: BOT });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [BOT], nextCursor: null });
  if (path === `${BOT_PATH}/grants`) return json(botGrantsBody());
  if (path === `${BOT_PATH}/components`)
    return json({ components: [], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (path === `${ORGANIZATION}/people/me`)
    return json({
      person: personBody({
        id: "david",
        name: "David McKay",
        email: "david@northwind.example",
        role: "admin",
      }),
      openbotVersion: "v1.2.22",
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
      // A run then carries only what the page holds, and the server puts the rest back.
      ...(paged
        ? {
            runPartsByReference: true,
            runStateByReference: true,
            runHistoryByReference: true,
          }
        : {}),
    });
  if (/\/conversations\/[^/]+\/(activity|signal-busy|mark-read)$/.test(path))
    return new Response(null, { status: 204 });
  if (
    spokenAt !== null &&
    path === `${ORGANIZATION}/conversations/${CONVERSATION}`
  )
    return json({
      conversation: {
        id: CONVERSATION,
        name: "General Assistant",
        botIds: [BOT_ID],
        threadId: THREAD,
        active: true,
        lastMessageAt: spokenAt,
      },
    });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/refused-turns$/.test(path))
    // Newest first, as the API lists them.
    return json({
      refusedTurns: [...refused].reverse().map(served),
      nextCursor: null,
    });
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`)
    return json(
      {
        ...credentials(),
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
      },
      201,
    );
  const ran = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/${CONVERSATION}/runs/([^/]+)$`),
  );
  if (ran)
    return json({
      run: {
        id: decodeURIComponent(ran[1] ?? ""),
        outcome: "succeeded",
        endedAt: new Date().toISOString(),
      },
    });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json(
      storedPage(
        thread,
        paged ? new URL(request.url).searchParams : new URLSearchParams(),
      ),
    );
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "run-ended-unheard.fixture.tsx")],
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
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  if (!asked) return;
  const script = await bundle();
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  server = Bun.serve<{ open: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request, bun) {
      const url = new URL(request.url);
      if (request.headers.get("upgrade") === "websocket") {
        const token = url.searchParams.get("join_token") ?? "";
        if (!tokens.delete(token))
          return new Response("forbidden", { status: 403 });
        return bun.upgrade(request, { data: { open: true } })
          ? undefined
          : new Response("upgrade failed", { status: 400 });
      }
      const path = url.pathname;
      if (path === "/conversation.js")
        return new Response(script, {
          headers: { "content-type": "text/javascript" },
        });
      const font = join(inter, path.split("/").pop() ?? "");
      if (path.startsWith("/files/") && existsSync(font))
        return new Response(Bun.file(font));
      if (path.startsWith("/api/"))
        return (await answer(request)) ?? json({ detail: "Not found." }, 404);
      const theme = url.searchParams.get("theme") ?? "light";
      return new Response(
        `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>${servedStyles}</style></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
    },
    websocket: {
      close(socket) {
        socket.data.open = false;
      },
      message(socket, message) {
        if (!isPhoenixFrame(message)) return;
        const [joinRef, ref, topic, name, payload] = JSON.parse(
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
        const send: Send = (event, body) => {
          if (socket.data.open && socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, topic, event, body]));
        };
        joined(send, (payload ?? {}) as Record<string, unknown>);
      },
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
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
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

/** The styles for everything now on the page, as the app's build makes them. */
async function stylesOf(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  return stylesheet([...new Set(classes)]);
}

/** Styled for everything now on the page, as the app's build styles it. */
async function style(page: Page) {
  await page.addStyleTag({ content: await stylesOf(page) });
}

/**
 * The conversation top to bottom as the person sees it: each of these words where it is drawn, and
 * the refusal's card, in the order of their places on the screen (the transcript draws some rows in
 * a different DOM order than they show, so it is read from where they are, not where they sit).
 */
function drawnOrder(
  page: Page,
  shown: {
    words: string[];
    refusals: Record<string, string>;
  } = {
    words: [READY, "Ready", AGAIN, RESTORED, "Restored"],
    refusals: { refusal: ORGANIZATION_ACCESS_REMOVED },
  },
) {
  return page.evaluate(({ words, refusals }) => {
    const log = document.querySelector(
      '[data-slot="message-scroller-content"]',
    );
    if (!log) return [];
    const found: { what: string; top: number }[] = [];
    const walker = document.createTreeWalker(log, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim() ?? "";
      if (!words.includes(text)) continue;
      const parent = node.parentElement;
      if (!parent || parent.closest('[data-testid="transcript-stopped"]'))
        continue;
      found.push({ what: text, top: parent.getBoundingClientRect().top });
    }
    for (const card of log.querySelectorAll(
      '[data-testid="transcript-stopped"]',
    ))
      for (const [name, sentence] of Object.entries(refusals))
        if (card.textContent?.includes(sentence))
          found.push({
            what: name,
            top: card.getBoundingClientRect().top,
          });
    return found.sort((a, b) => a.top - b.top).map((one) => one.what);
  }, shown);
}

const signInAgain = (page: Page) =>
  page.getByRole("link", { name: "Sign in again" });

/** Type a message and send it. */
async function send(page: Page, text: string) {
  const box = page.getByRole("textbox", { name: "Message" });
  await box.click();
  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+A" : "Control+A",
  );
  await page.keyboard.press("Backspace");
  await page.keyboard.type(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

async function shoot(
  page: Page,
  step: string,
  engine: string,
  theme: string,
  width: number,
) {
  if (!shots) return;
  await style(page);
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(
      shots,
      `refused-turn-order-${step}-${engine}-${theme}-${width}.png`,
    ),
  });
}

/** Where the page is opened: the conversation, with the test's quiet period. */
const address = (theme: string) =>
  `${origin}/channel/${CONVERSATION}?quietMs=400&theme=${theme}${paged ? "&deploymentFirst=1" : ""}`;

const LOOKS = [
  { theme: "light", width: 1440, height: 900 },
  { theme: "dark", width: 390, height: 844 },
] as const;

describe.skipIf(!asked)("a refused turn, then access restored", () => {
  for (const engine of engines)
    for (const look of LOOKS)
      test(`keeps its place and drops Sign in again, live and after a reload, in ${engine}, ${look.theme}, ${look.width}px`, async () => {
        reset();
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width: look.width, height: look.height },
          colorScheme: look.theme,
          reducedMotion: "reduce",
        });
        page.on("pageerror", (error) => console.error(error));
        const order = [READY, "Ready", AGAIN, "refusal", RESTORED, "Restored"];
        try {
          await page.goto(address(look.theme));
          await page
            .getByRole("textbox", { name: "Message" })
            .waitFor({ timeout: 15_000 });
          await style(page);

          // It works.
          await send(page, READY);
          await page
            .getByText("Ready", { exact: true })
            .waitFor({ timeout: 15_000 });

          // The key is gone: the backend can't start the turn, and the words go back in the box.
          mode = "not-started";
          await send(page, AGAIN);
          await page
            .getByTestId("transcript-stopped")
            .waitFor({ timeout: 15_000 });

          // Sent again, it is refused for the organization, with Sign in again.
          mode = "access-removed";
          await send(page, AGAIN);
          await signInAgain(page).first().waitFor({ timeout: 15_000 });
          await shoot(page, "refused", engine, look.theme, look.width);
          expect(refused).toHaveLength(1);
          // The first copy never reached the thread, so the kept turn came after it.
          expect(refused[0]?.afterMessageIds.length).toBe(3);

          // Sign in again is a whole page load. Access is back, and the next message is answered.
          mode = "answers";
          await page.reload();
          await page
            .getByText(AGAIN, { exact: true })
            .first()
            .waitFor({ timeout: 15_000 });
          await send(page, RESTORED);
          await page
            .getByText("Restored", { exact: true })
            .waitFor({ timeout: 15_000 });
          await shoot(page, "restored-live", engine, look.theme, look.width);
          // What the screen showed first, for the log: a red run says where the card was.
          console.log(
            `[${engine}] live: ${(await drawnOrder(page)).join(" | ")}`,
          );
          await expectSettled(() => drawnOrder(page)).toEqual(order);
          await expectSettled(() => signInAgain(page).count()).toBe(0);
          // The refusal is still said, where it happened.
          await expectSettled(() =>
            page
              .getByRole("alert")
              .filter({ hasText: ORGANIZATION_ACCESS_REMOVED })
              .count(),
          ).toBe(1);

          // And after a reload.
          await page.reload();
          await page
            .getByText("Restored", { exact: true })
            .waitFor({ timeout: 15_000 });
          await page
            .getByRole("alert")
            .filter({ hasText: ORGANIZATION_ACCESS_REMOVED })
            .waitFor({ timeout: 15_000 });
          await shoot(
            page,
            "restored-reloaded",
            engine,
            look.theme,
            look.width,
          );
          await expectSettled(() => drawnOrder(page)).toEqual(order);
          await expectSettled(() => signInAgain(page).count()).toBe(0);
        } finally {
          await page.close();
        }
      }, 180_000);
});

const ROUTINE = "Summarise this morning's inbox.";
const ROUTINE_REFUSED =
  "This Bot uses openai/gpt-6.1-terra, which isn't an allowed model. Ask an admin to allow it.";

/** Why a routine's run was refused: a rule an admin set, or no plan to run on. */
const NOT_ALLOWED: Pick<Kept, "code" | "detail"> = {
  code: "MODEL_NOT_ALLOWED",
  detail: ROUTINE_REFUSED,
};
const NO_PLAN: Pick<Kept, "code" | "detail"> = {
  code: "PLAN_REQUIRED",
  detail: "Your organization needs a plan to run Bots.",
};

/*
 * NO BROWSER SENT THESE, SO NO BROWSER'S BODY NAMED WHAT THEY CAME AFTER. A routine refused at
 * admission kept no anchor, and a turn kept before refused turns named every message they came after
 * kept one that never reached the thread: both were drawn at the end, below every later turn. The
 * server places them from its own record of the thread's runs (each run's last message and the
 * person's message it answered), and the conversation draws them where they happened.
 */
describe.skipIf(!asked)(
  "a routine's refused turn and one kept with a single lost anchor",
  () => {
    for (const engine of engines)
      for (const look of LOOKS)
        test(`stay where they happened, below no later turn, live and after a reload, in ${engine}, ${look.theme}, ${look.width}px`, async () => {
          reset();
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: { width: look.width, height: look.height },
            colorScheme: look.theme,
            reducedMotion: "reduce",
          });
          page.on("pageerror", (error) => console.error(error));
          const shown = {
            words: [READY, "Ready", ROUTINE, AGAIN, RESTORED, "Restored"],
            refusals: {
              "routine refused": ROUTINE_REFUSED,
              "access removed": ORGANIZATION_ACCESS_REMOVED,
            },
          };
          const order = [
            READY,
            "Ready",
            AGAIN,
            "access removed",
            ROUTINE,
            "routine refused",
            RESTORED,
            "Restored",
          ];
          try {
            await page.goto(address(look.theme));
            await page
              .getByRole("textbox", { name: "Message" })
              .waitFor({ timeout: 15_000 });
            await style(page);
            await send(page, READY);
            await page
              .getByText("Ready", { exact: true })
              .waitFor({ timeout: 15_000 });

            // An old row kept after that turn; later, while nobody watches, a routine is refused.
            keepOldRow(AGAIN, ORGANIZATION_ACCESS_REMOVED);
            await expectSettled(() => Date.now()).toBeGreaterThan(
              Date.parse(refused.at(-1)?.createdAt ?? "") + 5,
            );
            refuseRoutine(ROUTINE, ROUTINE_REFUSED);

            await page.reload();
            await page
              .getByText(ROUTINE, { exact: true })
              .waitFor({ timeout: 15_000 });
            await page
              .getByText(AGAIN, { exact: true })
              .waitFor({ timeout: 15_000 });
            await send(page, RESTORED);
            await page
              .getByText("Restored", { exact: true })
              .waitFor({ timeout: 15_000 });
            await shoot(page, "routine-live", engine, look.theme, look.width);
            console.log(
              `[${engine}] routine live: ${(await drawnOrder(page, shown)).join(" | ")}`,
            );
            await expectSettled(() => drawnOrder(page, shown)).toEqual(order);
            await expectSettled(() => signInAgain(page).count()).toBe(0);

            await page.reload();
            await page
              .getByText("Restored", { exact: true })
              .waitFor({ timeout: 15_000 });
            await page
              .getByText(ROUTINE, { exact: true })
              .waitFor({ timeout: 15_000 });
            await shoot(
              page,
              "routine-reloaded",
              engine,
              look.theme,
              look.width,
            );
            await expectSettled(() => drawnOrder(page, shown)).toEqual(order);
            await expectSettled(() => signInAgain(page).count()).toBe(0);
          } finally {
            await page.close();
          }
        }, 180_000);
  },
);

/*
 * NOT EVERY REFUSED TURN NEVER RAN. FOUND BY THE SERVER-KILLED TEST, 28 DEC 2026: a turn whose server
 * went away while it answered said nothing once its conversation was opened again, and half an answer
 * read as a whole one. The part it got done was taken for the answer to its message sent again.
 */
const CUT_SHORT = [
  {
    name: "a connected Bot's, cut off while it talked",
    usedTool: false,
    code: "RUN_CUT_OFF",
    detail: "This was cut off. It may already have done part of it.",
  },
  {
    name: "a connected Bot's, cut off after it used a tool",
    usedTool: true,
    code: "RUN_CUT_OFF",
    detail: "This was cut off. It may already have done part of it.",
  },
  {
    name: "a built-in Bot's, refused as it was carried on after it used a tool",
    usedTool: true,
    code: "MODEL_NOT_ALLOWED",
    detail: ROUTINE_REFUSED,
  },
];

describe.skipIf(!asked)("a turn that ran, then ended part way", () => {
  for (const engine of engines)
    for (const [at, { name, usedTool, ...kept }] of CUT_SHORT.entries())
      for (const look of LOOKS)
        test(`${name}: opened again, it says so once under its message, in ${engine}, ${look.theme}, ${look.width}px`, async () => {
          reset();
          cutOffTurn(kept, usedTool);
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: { width: look.width, height: look.height },
            colorScheme: look.theme,
            reducedMotion: "reduce",
          });
          page.on("pageerror", (error) => console.error(error));
          try {
            await page.goto(address(look.theme));
            await page.getByText(PART).waitFor({ timeout: 15_000 });
            await shoot(
              page,
              `cut-short-${at + 1}`,
              engine,
              look.theme,
              look.width,
            );
            const log = page.locator('[data-slot="message-scroller-content"]');
            await expectSettled(() => log.getByText(kept.detail).count()).toBe(
              1,
            );
            await expectSettled(() =>
              log.getByText(LONG, { exact: true }).count(),
            ).toBe(1);
            await expectSettled(() =>
              page.getByRole("textbox", { name: "Message" }).isEnabled(),
            ).toBe(true);
          } finally {
            await page.close();
          }
        }, 60_000);
});

const HOURLY = "Check the support inbox.";
const ASKED_SINCE = "Which customer wrote most?";
const ANSWERED_SINCE = "Northwind wrote most.";
/** The steps of each routine run: a call and its result apiece, so three runs are over a page. */
const STEPS = 20;
/** What each run reports under its first line: a screenful, so the conversation doesn't read back by itself. */
const REPORT = Array.from(
  { length: 24 },
  (_, line) => `Message ${line + 1} was read and filed.`,
).join("\n\n");

/**
 * A routine's run as the thread keeps one: the app's own line for what started it (never a message
 * from the person), its steps, and its reply. `recordedAs` is what the server's record of the run
 * says it wrote last.
 */
function routineRan(name: string, minute: number, recordedAs?: string) {
  const reply = `${name}-reply`;
  thread.push({
    id: turnOriginMessageId(name),
    role: "activity",
    activityType: TURN_ORIGIN_ACTIVITY,
    content: { kind: "routine", instruction: HOURLY },
  } as Said);
  for (let step = 0; step < STEPS; step += 1) {
    const call = `${name}-call-${step}`;
    thread.push(
      {
        id: `${name}-step-${step}`,
        role: "assistant",
        content: "",
        toolCalls: [{ id: call, name: "search_inbox", args: "{}" }],
      } as Said,
      {
        id: `${name}-result-${step}`,
        role: "tool",
        content: "{}",
        toolCallId: call,
      } as Said,
    );
  }
  thread.push({
    id: reply,
    role: "assistant",
    content: `Done: ${name}.\n\n${REPORT}`,
  });
  recorded.push({ asked: null, last: recordedAs ?? reply, at: at(minute) });
}

/** A time in the night the routine ran through. */
const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 29, 0, minute)).toISOString();

function routineRefused(minute: number, why = NOT_ALLOWED) {
  refuseRoutine(HOURLY, why.detail);
  const turn = refused.at(-1);
  if (!turn) throw new Error("nothing was kept");
  turn.code = why.code;
  const before = ranBefore(at(minute));
  turn.createdAt = at(minute);
  turn.afterMessageId = before[0] ?? null;
  turn.afterMessageIds = before;
}

/** A person's question and its answer, some time after. */
function personAsked(minute: number) {
  thread.push(
    { id: "asked-since", role: "user", content: ASKED_SINCE },
    { id: "answered-since", role: "assistant", content: ANSWERED_SINCE },
  );
  recorded.push({
    asked: "asked-since",
    last: "answered-since",
    at: at(minute),
  });
}

/*
 * A TURN THAT DIDN'T HAPPEN NEVER SITS BELOW ONES THAT DID. A routine was refused several times in a
 * row, then ran every hour. The refusals stayed at the bottom of the conversation, under every later
 * reply, through a reload: a long conversation opens at its newest page, the messages the refusals
 * came after were further back than that, and a refusal with none of its messages held was drawn at
 * the end.
 */
const PLACES = [
  {
    name: "after a run further back than the page it opens at",
    seed: () => {
      routineRan("first", 1);
      for (const minute of [10, 11, 12]) routineRefused(minute);
      for (const hour of [1, 2]) routineRan(`later-${hour}`, 20 + hour);
      personAsked(30);
      for (let hour = 3; hour <= 22; hour += 1)
        routineRan(`later-${hour}`, 30 + hour);
    },
    above: "Done: first.",
    below: "Done: later-1.",
  },
  {
    name: "before anything had run",
    seed: () => {
      for (const minute of [10, 11, 12]) routineRefused(minute);
      for (const hour of [1, 2]) routineRan(`later-${hour}`, 20 + hour);
      personAsked(30);
      for (let hour = 3; hour <= 22; hour += 1)
        routineRan(`later-${hour}`, 30 + hour);
    },
    above: null,
    below: "Done: later-1.",
  },
  {
    name: "after a run whose last message the conversation keeps under another id",
    seed: () => {
      personAsked(1);
      routineRan("first", 2, "never-reached-the-thread");
      for (const minute of [10, 11, 12]) routineRefused(minute);
      routineRan("later-1", 20);
    },
    above: "Done: first.",
    below: "Done: later-1.",
  },
  {
    name: "after a run further back, on a server that doesn't say what came since",
    seed: () => {
      saysSince = false;
      routineRan("first", 1);
      for (const minute of [10, 11, 12]) routineRefused(minute);
      for (let hour = 1; hour <= 22; hour += 1)
        routineRan(`later-${hour}`, 20 + hour);
    },
    above: "Done: first.",
    below: "Done: later-1.",
  },
];

describe.skipIf(!asked)("refused turns, then turns that ran", () => {
  for (const engine of engines)
    for (const look of LOOKS)
      for (const [number, place] of PLACES.entries())
        test(`the newest reply is last, and the refusals are where they happened: ${place.name}, in ${engine}, ${look.theme}, ${look.width}px`, async () => {
          reset();
          paged = true;
          place.seed();
          const newest = String(thread.at(-1)?.content).split("\n")[0] ?? "";
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const opened = () =>
            browser.newPage({
              viewport: { width: look.width, height: look.height },
              colorScheme: look.theme,
              reducedMotion: "reduce",
            });
          // A look at it first, by somebody else, for the styles it takes.
          const first = await opened();
          try {
            await first.goto(address(look.theme));
            await first
              .getByText(newest, { exact: true })
              .waitFor({ timeout: 15_000 });
            await first
              .getByRole("textbox", { name: "Message" })
              .waitFor({ timeout: 15_000 });
            servedStyles = await stylesOf(first);
          } finally {
            await first.close();
          }
          const page = await opened();
          page.on("pageerror", (error) => console.error(error));
          const shown = {
            words: [
              newest,
              place.below,
              RESTORED,
              "Restored",
              ...(place.above ? [place.above] : []),
            ],
            refusals: { refusal: ROUTINE_REFUSED },
          };
          const drawn = () => drawnOrder(page, shown);
          const shot = (step: string) =>
            shoot(
              page,
              `place-${number + 1}-${step}`,
              engine,
              look.theme,
              look.width,
            );
          try {
            await page.goto(address(look.theme));
            await page
              .getByText(newest, { exact: true })
              .waitFor({ timeout: 15_000 });
            await style(page);
            await shot("opened");
            await expectSettled(async () => (await drawn()).at(-1)).toBe(
              newest,
            );

            // Scrolled back to them, all three are where they happened, together.
            const inPlace = [
              ...(place.above ? [place.above] : []),
              "refusal",
              "refusal",
              "refusal",
              place.below,
            ];
            const log = page.locator('[data-slot="message-scroller-viewport"]');
            const aroundThem = async () => {
              await log.evaluate((element) => {
                element.scrollTop = 0;
              });
              const order = await drawn();
              const first = order.indexOf("refusal");
              return order.slice(
                Math.max(0, first - (place.above ? 1 : 0)),
                order.indexOf(place.below) + 1,
              );
            };
            await expectSettled(aroundThem).toEqual(inPlace);
            await shot("scrolled-back");

            // Live: the page stays open, and the next turn's reply is last.
            await send(page, RESTORED);
            await page
              .getByText("Restored", { exact: true })
              .waitFor({ timeout: 15_000 });
            await expectSettled(async () => (await drawn()).slice(-2)).toEqual([
              RESTORED,
              "Restored",
            ]);

            // After a reload too.
            await page.reload();
            await page
              .getByText("Restored", { exact: true })
              .waitFor({ timeout: 15_000 });
            await style(page);
            await shot("reloaded");
            await expectSettled(async () => (await drawn()).at(-1)).toBe(
              "Restored",
            );
            await expectSettled(aroundThem).toEqual(inPlace);
          } finally {
            await page.close();
          }
        }, 180_000);

  /*
   * And on a page nobody touches: a refusal shows as it happens, as a reply does, and when the
   * routine next runs its reply is last, with the refusals still above it. They used to wait until
   * the conversation was opened again.
   */
  for (const engine of engines)
    for (const why of [NOT_ALLOWED, NO_PLAN])
      test(`a page left open shows each refusal as it happens, then the routine's next run below them: ${why.code}, in ${engine}`, async () => {
        reset();
        paged = true;
        spokenAt = at(2);
        // Kept under an id the thread never got, so nothing before the refusal can place it.
        routineRan("first", 2, "never-reached-the-thread");
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width: 1440, height: 900 },
        });
        page.on("pageerror", (error) => console.error(error));
        const drawn = () =>
          drawnOrder(page, {
            words: ["Done: first.", "Done: later-1."],
            refusals: { refusal: why.detail },
          });
        // The page is seen again, which is when it asks what it missed (`catch-up.ts`).
        // It is answered before the next step: asked again meanwhile, the page takes that answer.
        const conversationRead = () =>
          page.waitForResponse(
            (answer) =>
              new URL(answer.url()).pathname ===
              `${ORGANIZATION}/conversations/${CONVERSATION}`,
          );
        const seenAgain = () =>
          Promise.all([
            conversationRead(),
            page.evaluate(() =>
              document.dispatchEvent(
                new Event("visibilitychange", { bubbles: true }),
              ),
            ),
          ]);
        try {
          await Promise.all([conversationRead(), page.goto(address("light"))]);
          await page
            .getByText("Done: first.", { exact: true })
            .waitFor({ timeout: 15_000 });
          await expectSettled(drawn).toEqual(["Done: first."]);

          routineRefused(10, why);
          spokenAt = at(10);
          await seenAgain();
          await expectSettled(drawn).toEqual(["Done: first.", "refusal"]);

          // Refused again, which the conversation isn't told of: only the first of a stretch is news.
          routineRefused(11, why);
          await seenAgain();
          await expectSettled(drawn).toEqual([
            "Done: first.",
            "refusal",
            "refusal",
          ]);

          routineRan("later-1", 20);
          spokenAt = at(20);
          await seenAgain();
          await expectSettled(drawn).toEqual([
            "Done: first.",
            "refusal",
            "refusal",
            "Done: later-1.",
          ]);
        } finally {
          await page.close();
        }
      }, 120_000);
});
