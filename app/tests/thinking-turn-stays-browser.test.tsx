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
import { waitUntil } from "../../tests/support/wait-until";
import { browserBuild } from "./browser-bundle";

/**
 * WHILE THE BOT THINKS, THE TURN STAYS ON SCREEN: THE PERSON'S MESSAGE AND THE LINE SAYING WHAT THE
 * BOT IS DOING, IN EVERY FRAME, THROUGH EVERY JOIN AGAIN.
 *
 * Found in dogfooding (20 Dec 2026), on OpenBot Desktop: a model at its highest reasoning level
 * thought for minutes with nothing to send, the quiet watch joined the thread again each time it went
 * quiet, and the whole message area went blank, sometimes for over a minute, then "flashed back". A
 * join that can't resume from what the agent holds draws the thread again from its replay: the agent
 * is emptied and filled again event by event (`resumesFromWhatItHas` in kept-agents.ts). Drawn as it
 * went, every row left the screen at once; and the room the scroller held for the turn, a fixed
 * height, was left standing with nothing in it, so the view at the end showed nothing at all.
 *
 * The real conversation (`ChannelChat`, run-ended-unheard.fixture.tsx), styled by the app's
 * stylesheet, against a server on this machine that answers as the API and the runtime do, two ways:
 *
 * - `built-in Bot`: the runtime in Intelligence mode, with the thread's gateway. The page heard the
 *   run under the ids its events went out with; the store keeps them under ids of its own. A join
 *   that names the place the page heard is told the gateway can't find it, joins again from
 *   nothing, and is replayed the whole thread under the store's ids.
 * - `connected AG-UI Bot`: a stock AG-UI agent over plain HTTP, which knows nothing of OpenBot: its
 *   join replays the whole thread as events with no numbering, then streams the run.
 *
 * A conversation of thirteen turns, each with its steps. The person sends; the Bot says what it is
 * doing, then thinks with nothing sent, past the quiet period (shortened here, `?quietMs=`) several
 * times over. Every frame, until it answers: a message is in view, the person's message is in view,
 * and so is the line saying what the Bot is doing (`role="status"`). Then the answer is in view.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/thinking-turn-stays-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, as CI runs it and as OpenBot
 * Desktop draws on a Mac. With OPENBOT_APP_SHOTS=<dir> the conversation is saved mid-thought, after
 * the page has joined again, as thinking-turn-stays-<way>-<engine>.png.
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
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;

/** The quiet period here: the page asks about a quiet run, and joins it again, this often. */
const QUIET_MS = 3_000;
/** How long the Bot thinks with nothing sent: the quiet period this many times over, and a half. */
const QUIET_PERIODS = 3;
const TURNS = 13;
/** Each past turn's steps: a thread long enough that drawing it again takes a while. */
const STEPS = 30;

const ASKED =
  "Think hard about the launch plan and give me your recommendation.";
const DOING =
  "Comparing the three launch options against last quarter's numbers.";
const ANSWER = "A staged launch to existing customers carries the least risk.";
const PAST_ANSWER =
  "Here is what changed in the quarterly numbers since last week. Signups rose in the second half, churn held flat, and expansion revenue doubled on the back of two large renewals.";

type Way = "built-in Bot" | "connected AG-UI Bot";
type Fields = Record<string, unknown>;

/** The thread's past, as the store keeps its messages and as each run's events replay. */
function past(): {
  messages: unknown[];
  runs: { runId: string; events: Fields[] }[];
} {
  const messages: unknown[] = [];
  const runs: { runId: string; events: Fields[] }[] = [];
  for (let turn = 1; turn <= TURNS; turn += 1) {
    const runId = `past-${turn}`;
    const user = {
      id: `u${turn}`,
      role: "user",
      content: `Question ${turn} about the numbers`,
    };
    const events: Fields[] = [
      {
        type: "RUN_STARTED",
        input: {
          threadId: THREAD,
          runId,
          messages: [user],
          tools: [],
          context: [],
          state: {},
        },
      },
    ];
    messages.push(user);
    for (let step = 0; step < STEPS; step += 1) {
      const toolCallId = `${runId}-call-${step}`;
      const args = JSON.stringify({ query: `numbers ${step}` });
      const result = "found ".repeat(200);
      messages.push(
        {
          id: `${runId}-step-${step}`,
          role: "assistant",
          toolCalls: [
            {
              id: toolCallId,
              type: "function",
              function: { name: "search_files", arguments: args },
            },
          ],
        },
        {
          id: `${runId}-result-${step}`,
          role: "tool",
          toolCallId,
          content: result,
        },
      );
      events.push(
        {
          type: "TOOL_CALL_START",
          toolCallId,
          toolCallName: "search_files",
          parentMessageId: `${runId}-step-${step}`,
        },
        { type: "TOOL_CALL_ARGS", toolCallId, delta: args },
        { type: "TOOL_CALL_END", toolCallId },
        {
          type: "TOOL_CALL_RESULT",
          messageId: `${runId}-result-${step}`,
          toolCallId,
          role: "tool",
          content: result,
        },
      );
    }
    messages.push({ id: `a${turn}`, role: "assistant", content: PAST_ANSWER });
    events.push(
      { type: "TEXT_MESSAGE_START", messageId: `a${turn}`, role: "assistant" },
      {
        type: "TEXT_MESSAGE_CONTENT",
        messageId: `a${turn}`,
        delta: PAST_ANSWER,
      },
      { type: "TEXT_MESSAGE_END", messageId: `a${turn}` },
      { type: "RUN_FINISHED" },
    );
    runs.push({ runId, events });
  }
  return { messages, runs };
}
const PAST = past();

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

type Send = (name: string, payload: unknown) => void;
type SocketData = { open: boolean };
type Scene = {
  way: Way;
  runId: string | null;
  /** The person's message, as the run was sent it. */
  sent: { id: string } | null;
  /** The run going now: its events so far, in order. */
  live: Fields[];
  over: boolean;
  stored: unknown[];
  /** Sockets joined to the live run (gateway) and HTTP streams open on it (plain AG-UI). */
  listeners: Set<Send>;
  streams: Set<ReadableStreamDefaultController<Uint8Array>>;
  /** Joins asked for after the run started: each one the page joining the thread again. */
  rejoins: number;
  tokens: Set<string>;
  /** Whether the gateway replays from the store, its own buffer having moved on. */
  fromStore: boolean;
};
let scene: Scene;
const freshScene = (way: Way): Scene => ({
  way,
  runId: null,
  sent: null,
  live: [],
  over: false,
  stored: PAST.messages,
  listeners: new Set(),
  streams: new Set(),
  rejoins: 0,
  tokens: new Set(),
  fromStore: false,
});

/**
 * A thread event as the gateway sends it: numbered within the thread, under the id it is known by.
 * Heard live, an event of the run going on has a live id; the store keeps every event under an id of
 * its own, and a replay from the store sends that one.
 */
function numbered(
  runId: string,
  seq: number,
  fields: Fields,
  from: "live" | "store",
): Fields {
  return {
    ...fields,
    threadId: THREAD,
    runId,
    run_id: runId,
    metadata: { cpki_event_id: `${from}-${seq}`, cpki_event_seq: seq },
  };
}
/**
 * Every event of the thread in order: from the gateway's own buffer, under the ids they went out
 * with, until a join names a place the buffer no longer holds; from then on from the store, under
 * the store's ids.
 */
function threadReplay(): Fields[] {
  const from = scene.fromStore ? "store" : "live";
  const out: Fields[] = [];
  for (const run of PAST.runs)
    for (const fields of run.events)
      out.push(numbered(run.runId, out.length, fields, from));
  if (scene.runId)
    for (const fields of scene.live)
      out.push(numbered(scene.runId, out.length, fields, from));
  return out;
}
const pastEventCount = PAST.runs.reduce(
  (count, run) => count + run.events.length,
  0,
);

const frames = (events: unknown[]) =>
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
const encode = (text: string) => new TextEncoder().encode(text);

/** An event of the run going on, kept and sent to everyone joined to it. */
function emit(fields: Fields) {
  const runId = scene.runId ?? "run";
  scene.live.push(fields);
  const seq = pastEventCount + scene.live.length - 1;
  for (const send of scene.listeners)
    send("ag_ui_event", numbered(runId, seq, fields, "live"));
  for (const stream of scene.streams) {
    try {
      stream.enqueue(encode(frames([{ ...fields, threadId: THREAD, runId }])));
      if (fields.type === "RUN_FINISHED") stream.close();
    } catch {
      scene.streams.delete(stream);
    }
  }
}

/** A gateway channel joined to the thread. */
function joined(send: Send, params: Fields) {
  const mode = params.stream_mode === "run" ? "run" : "connect";
  const place =
    typeof params.last_seen_event_id === "string"
      ? params.last_seen_event_id
      : null;
  if (mode === "connect" && scene.runId) scene.rejoins += 1;
  if (mode === "run") {
    // The run's own join: its start, heard live.
    scene.listeners.add(send);
    if (scene.live.length === 0) emit(runStarted());
    return;
  }
  if (place?.startsWith("live-")) {
    // The buffer has moved on: the thread is the store's now, under the store's own ids.
    scene.fromStore = true;
    send("replay_complete", { latestEventId: null, cursorFound: false });
    return;
  }
  const all = threadReplay();
  const after = place ? Number(place.slice("store-".length)) : -1;
  for (const event of all.slice(after + 1)) send("ag_ui_event", event);
  const last = all.at(-1) as
    | { metadata?: { cpki_event_id?: string } }
    | undefined;
  const latest = last?.metadata?.cpki_event_id ?? null;
  send("replay_complete", { latestEventId: latest });
  if (!scene.runId || scene.over) {
    send("stream_idle", { latestEventId: latest });
    return;
  }
  scene.listeners.add(send);
}

function runStarted(): Fields {
  return {
    type: "RUN_STARTED",
    input: {
      threadId: THREAD,
      runId: scene.runId,
      messages: scene.sent ? [scene.sent] : [],
      tools: [],
      context: [],
      state: {},
    },
  };
}

/** How long a run of a long thread takes to come down when a join replays it. */
const REPLAY_RUN_MS = 60;

/**
 * A plain AG-UI join: the whole thread replayed with no numbering, a run at a time as a long thread
 * comes down over the network, then the run going on as it goes.
 */
function plainJoin(): Response {
  if (scene.runId) scene.rejoins += 1;
  const replay = PAST.runs.map((run) =>
    frames(
      run.events.map((fields) => ({
        ...fields,
        threadId: THREAD,
        runId: run.runId,
      })),
    ),
  );
  if (!scene.runId || scene.over)
    return new Response(replay.join(""), {
      headers: { "content-type": "text/event-stream" },
    });
  const runId = scene.runId;
  return held([
    ...replay,
    frames(
      scene.live.map((fields) => ({ ...fields, threadId: THREAD, runId })),
    ),
  ]);
}

/** A plain AG-UI run: streamed as it goes, held open while the Bot thinks. */
function plainRun(): Response {
  const response = held([]);
  emit(runStarted());
  return response;
}

/**
 * An event stream that sends `replay` a part at a time, then is held open for the run's events as
 * they come, until the run ends or the page lets it go.
 */
function held(replay: string[]): Response {
  let own: ReadableStreamDefaultController<Uint8Array> | null = null;
  return new Response(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        own = controller;
        try {
          for (const part of replay) {
            controller.enqueue(encode(part));
            await sleep(REPLAY_RUN_MS);
          }
        } catch {
          return;
        }
        scene.streams.add(controller);
      },
      cancel() {
        if (own) scene.streams.delete(own);
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
let origin = "";
let minted = 0;
const credentials = () => {
  minted += 1;
  const joinToken = `join-token-${minted}`;
  scene.tokens.add(joinToken);
  return {
    threadId: THREAD,
    runId: scene.runId,
    joinToken,
    realtime: {
      clientUrl: `${origin.replace("http", "ws")}/client`,
      topic: `thread:${THREAD}`,
    },
  };
};

async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  const gateway = scene.way === "built-in Bot";
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      ...(gateway
        ? {
            mode: "intelligence",
            intelligence: { wsUrl: `${origin.replace("http", "ws")}/client` },
          }
        : { mode: "sse" }),
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) {
    if (!gateway) return plainJoin();
    // Nothing going: the runtime has nothing to join, and the conversation is the thread's messages.
    if (!scene.runId) return new Response(null, { status: 204 });
    return json(credentials());
  }
  if (path.endsWith("/run")) {
    const input = (await request.json()) as {
      runId: string;
      messages: { id: string; role?: string }[];
    };
    scene.runId = input.runId;
    scene.sent =
      input.messages.filter((message) => message.role === "user").at(-1) ??
      null;
    scene.stored = input.messages;
    return gateway ? json(credentials()) : plainRun();
  }
  if (path === BOT_PATH) return json({ bot: BOT });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [BOT], nextCursor: null });
  if (path === `${BOT_PATH}/grants`) return json(botGrantsBody());
  if (path === `${BOT_PATH}/components`)
    return json({ components: [], nextCursor: null });
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (path === `${ORGANIZATION}/people/me`)
    return json({
      person: personBody({
        id: "sam",
        name: "Sam Rivera",
        email: "sam.rivera@northwind.example",
        role: "member",
      }),
      openbotVersion: "v1.3.1",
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
    });
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/refused-turns$/.test(path))
    return json({ refusedTurns: [], nextCursor: null });
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`)
    return json(
      {
        ...credentials(),
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        runId: scene.over ? null : scene.runId,
        lastRun: scene.runId
          ? {
              id: scene.runId,
              outcome: scene.over ? "succeeded" : null,
              endedAt: scene.over ? new Date().toISOString() : null,
            }
          : null,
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
        outcome: scene.over ? "succeeded" : null,
        endedAt: scene.over ? new Date().toISOString() : null,
      },
    });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: scene.stored });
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
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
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

/** The page styled for every class it draws now: the room the scroller holds is a matter of layout. */
async function styled(page: Page, done: Set<string>) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  const fresh = classes.filter((name) => !done.has(name));
  if (fresh.length === 0) return;
  for (const name of fresh) done.add(name);
  await page.addStyleTag({ content: await stylesheet([...done]) });
}

type Frame = [string | null, string | null, string, string, unknown];
const browsers = new Map<string, Browser>();
let server: ReturnType<typeof Bun.serve<SocketData>> | undefined;

beforeAll(async () => {
  if (!asked) return;
  const script = await bundle();
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  server = Bun.serve<SocketData>({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch(request, bun) {
      const url = new URL(request.url);
      if (request.headers.get("upgrade") === "websocket") {
        // A join token opens one socket, once, as Intelligence's gateway takes it.
        const token = url.searchParams.get("join_token") ?? "";
        if (!scene.tokens.delete(token))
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
        return answer(request).then(
          (answered) => answered ?? json({ detail: "Not found." }, 404),
        );
      return new Response(
        `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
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
        ) as Frame;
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
          if (!socket.data.open || socket.readyState !== 1) {
            scene.listeners.delete(send);
            return;
          }
          socket.send(JSON.stringify([joinRef, null, topic, event, body]));
        };
        joined(send, (payload ?? {}) as Fields);
      },
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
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
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * Watches every frame from now: whether any message is in view, whether the person's message is,
 * and whether a status line is (`role="status"`, the line saying what the Bot is doing).
 */
function watchFrames(page: Page, sentId: string) {
  return page.evaluate((sent) => {
    const seen = { frames: 0, nothing: 0, noTurn: 0, noStatus: 0 };
    const inView = (element: Element, view: DOMRect) => {
      const box = element.getBoundingClientRect();
      return box.height > 0 && box.bottom > view.top && box.top < view.bottom;
    };
    const tick = () => {
      const viewport = document.querySelector(
        '[data-slot="message-scroller-viewport"]',
      );
      seen.frames += 1;
      if (!viewport) seen.nothing += 1;
      else {
        const view = viewport.getBoundingClientRect();
        const rows = [...viewport.querySelectorAll("[data-message-id]")];
        if (!rows.some((row) => inView(row, view))) seen.nothing += 1;
        const turn = viewport.querySelector(
          `[data-message-id="${CSS.escape(sent)}"]`,
        );
        if (!turn || !inView(turn, view)) seen.noTurn += 1;
        const status = [...viewport.querySelectorAll('[role="status"]')];
        if (!status.some((line) => inView(line, view))) seen.noStatus += 1;
      }
      (window as unknown as { __frames: typeof seen }).__frames = seen;
      if (!(window as unknown as { __stopFrames?: boolean }).__stopFrames)
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, sentId);
}

function framesSeen(page: Page) {
  return page.evaluate(() => {
    const own = window as unknown as {
      __frames: {
        frames: number;
        nothing: number;
        noTurn: number;
        noStatus: number;
      };
      __stopFrames?: boolean;
    };
    own.__stopFrames = true;
    return own.__frames;
  });
}

describe.skipIf(!asked)("a turn the Bot thinks on for a long time", () => {
  for (const engine of engines)
    for (const way of ["built-in Bot", "connected AG-UI Bot"] as const)
      test(`stays on screen through every join again, ${way}, in ${engine}`, async () => {
        scene = freshScene(way);
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width: 1280, height: 800 },
        });
        page.on("pageerror", (error) => console.error(error));
        const classes = new Set<string>();
        try {
          await page.goto(
            `${origin}/channel/${CONVERSATION}?quietMs=${QUIET_MS}`,
          );
          await page
            .getByText(`Question ${TURNS} about the numbers`)
            .waitFor({ timeout: 30_000 });
          await styled(page, classes);
          const box = page.getByRole("textbox", { name: "Message" });
          await box.click();
          await page.keyboard.type(ASKED);
          await page.getByRole("button", { name: "Send message" }).click();
          await waitUntil(() => scene.live.length > 0, "the run to start", {
            every: 20,
          });
          const sentId = scene.sent?.id;
          if (!sentId)
            throw new Error("the run carried no message of the person's");
          // The Bot says what it is doing.
          emit({ type: "REASONING_START", messageId: "doing" });
          emit({
            type: "REASONING_MESSAGE_START",
            messageId: "doing",
            role: "reasoning",
          });
          emit({
            type: "REASONING_MESSAGE_CONTENT",
            messageId: "doing",
            delta: DOING,
          });
          emit({ type: "REASONING_MESSAGE_END", messageId: "doing" });
          emit({ type: "REASONING_END", messageId: "doing" });
          await page.getByRole("status").filter({ hasText: DOING }).waitFor();
          await styled(page, classes);
          // Watched from once the conversation has followed the line into view.
          await page.waitForFunction(() => {
            const viewport = document.querySelector(
              '[data-slot="message-scroller-viewport"]',
            );
            const view = viewport?.getBoundingClientRect();
            return [
              ...(viewport?.querySelectorAll('[role="status"]') ?? []),
            ].some((line) => {
              const box = line.getBoundingClientRect();
              return (
                view &&
                box.height > 0 &&
                box.bottom <= view.bottom &&
                box.top >= view.top
              );
            });
          });
          await watchFrames(page, sentId);

          // Then thinks, with nothing sent, past the quiet period three times over.
          const rejoinsBefore = scene.rejoins;
          for (let quiet = 0; quiet < QUIET_PERIODS; quiet += 1) {
            await sleep(QUIET_MS);
            await styled(page, classes);
          }
          await sleep(QUIET_MS / 2);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            const name = way === "built-in Bot" ? "built-in" : "connected";
            await page.screenshot({
              path: join(shots, `thinking-turn-stays-${name}-${engine}.png`),
            });
          }
          const seen = await framesSeen(page);
          const rejoined = scene.rejoins - rejoinsBefore;

          emit({
            type: "TEXT_MESSAGE_START",
            messageId: "answer",
            role: "assistant",
          });
          emit({
            type: "TEXT_MESSAGE_CONTENT",
            messageId: "answer",
            delta: ANSWER,
          });
          emit({ type: "TEXT_MESSAGE_END", messageId: "answer" });
          emit({ type: "RUN_FINISHED" });
          scene.over = true;
          scene.stored = [
            ...(scene.stored as unknown[]),
            { id: "answer", role: "assistant", content: ANSWER },
          ];
          const answered = page.locator('[data-message-id="answer"]');
          await answered.waitFor({ timeout: 15_000 });
          await answered.scrollIntoViewIfNeeded();
          console.info(
            `[${engine}] ${way}: joined again ${rejoined} times; frames ${JSON.stringify(seen)}`,
          );

          // The scene happened: the page joined the thread again while the Bot thought.
          expect(rejoined).toBeGreaterThan(0);
          expect(seen.frames).toBeGreaterThan(0);
          // And in no frame did the turn leave the screen: no blank view, the person's message and the
          // line saying what the Bot is doing in view throughout.
          expect({
            nothing: seen.nothing,
            noTurn: seen.noTurn,
            noStatus: seen.noStatus,
          }).toEqual({
            nothing: 0,
            noTurn: 0,
            noStatus: 0,
          });
          // Once answered, the whole conversation is there, in order: the past, the turn, its answer.
          const order = await page.evaluate(() =>
            [...document.querySelectorAll("[data-message-id]")].map((row) =>
              row.getAttribute("data-message-id"),
            ),
          );
          const at = (id: string) => order.indexOf(id);
          expect(at("u1")).toBeGreaterThanOrEqual(0);
          expect(at(`u${TURNS}`)).toBeLessThan(at(sentId));
          expect(at(sentId)).toBeLessThan(at("answer"));
        } finally {
          for (const stream of scene.streams) {
            try {
              stream.close();
            } catch {}
          }
          await page.close();
        }
      }, 120_000);
});
