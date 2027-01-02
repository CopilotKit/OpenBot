import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { browserBuild } from "./browser-bundle";
import { still } from "./page-still";
import { style } from "./page-style";
import { isPhoenixFrame } from "./phoenix-frame";

/**
 * A real conversation and Home's box, in a real browser, against a server on this machine that
 * answers as the API, the runtime and the thread's gateway do.
 *
 * The page is `composer-long-paste.fixture.tsx`, bundled: the real conversation (`ChannelChat`), with
 * the runtime client the app uses, and Home's box, the real composer as Home draws it. Shared by the
 * real-browser tests of the message box: what a person pastes, drops and picks, and what a long
 * paste becomes.
 */

const APP = join(import.meta.dir, "..");
const ORGANIZATION = "/api/v2/organizations/default";
export const BOT_ID = "general-assistant";
export const CONVERSATION = "launch-conversation";
const THREAD = "launch-thread";
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;

export const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

type Send = (name: string, payload: unknown) => void;
type Frame = [string | null, string | null, string, string, unknown];
type Run = { id: string; events: unknown[]; over: boolean };

export type StoredFile = { name: string; mimeType: string; bytes: Uint8Array };

export type Scene = {
  /** The person's last message in each run the runtime took. */
  runs: unknown[];
  current: Run | null;
  listeners: Set<Send>;
  stored: unknown[];
  tokens: Set<string>;
  /** Every file uploaded, by its stored id. */
  files: Map<string, StoredFile>;
  /** The name of each file uploaded, in the order it arrived. */
  uploads: string[];
  removals: string[];
  /** Each run posted to the runtime's run address, whole, as it arrived. */
  posted: Record<string, unknown>[];
  /** Each conversation made, as the app asked for it. */
  created: Record<string, unknown>[];
};

const freshScene = (): Scene => ({
  runs: [],
  current: null,
  listeners: new Set(),
  stored: [],
  tokens: new Set(),
  files: new Map(),
  uploads: [],
  removals: [],
  posted: [],
  created: [],
});

export type ConversationServer = {
  origin: string;
  /** What the server has seen since the last `reset`. */
  scene: () => Scene;
  reset: () => void;
  /** Whether a new conversation's first run may go with the request that makes it, from here on. */
  firstRunInCreate: (on: boolean) => void;
  /**
   * From here on, the runtime streams each run on its own request (`mode: "sse"`, as OpenBot run
   * on this computer serves it), each run started at once and its first words held until
   * `firstWords` settles, so a test says when the Bot speaks rather than guessing at a clock; or,
   * with `null`, it hands out join tokens for the thread's gateway again (Intelligence mode).
   */
  streamed: (firstWords: Promise<void> | null) => void;
  /** Whether this OpenBot has a license of its own (`licenceStatus`), from here on. No to begin with. */
  ownLicence: (on: boolean) => void;
  /** Whether a run stays under way once it has begun, so Stop stays on screen, from here on. */
  holdsRuns: (on: boolean) => void;
  /** Ends the run under way that `holdsRuns` kept open, its answer finished, as the Bot ending its turn. */
  finishRun: () => void;
  /** More words of the answer under way that `holdsRuns` kept open, as the Bot streams them. */
  streamOn: (delta: string) => void;
  /**
   * A turn sent from another device, as the person's `text`: under way on the server, its first
   * words streamed, until `finish` ends it. So a test can send while a turn it did not start goes on.
   */
  elsewhere: (text: string) => { finish: () => void };
  /**
   * A run the server starts on its own, as it runs a job's turn on the job's queue: nothing on the
   * page asked for it, and the conversation's work doesn't list it. Under way at once, its `events`
   * (a step, say) streamed to whoever joins, and kept so until `finish`, which streams `last` and
   * ends it.
   */
  serverRun: (events: Record<string, unknown>[]) => {
    /** More of the run, as it streams, without ending it. */
    send: (more: Record<string, unknown>[]) => void;
    finish: (last?: Record<string, unknown>[]) => void;
  };
  /**
   * From here on, the thread's gateway holds what a join replays (the replay and its end), as a slow
   * replay on a long thread does, until the function handed back is called.
   */
  holdReplay: () => () => void;
  stop: () => Promise<void>;
};

/** A latch: `wait` resolves once `open` is called; open from the start. */
function latch() {
  let open = () => {};
  let wait: Promise<void> = Promise.resolve();
  return {
    close: () => {
      wait = new Promise<void>((resolve) => {
        open = resolve;
      });
      return () => open();
    },
    wait: () => wait,
  };
}

/**
 * The server, started. Every run answers at once with `answer`. Uploads are kept whole, by the type
 * the browser gave them, and served back the same way. A conversation made (`createConversation`)
 * is always `CONVERSATION`; where the deployment says `firstRunInCreate`, a run sent with it starts
 * as the runtime starts one, and its answer is the runtime's. `fixture` is the page, a file beside
 * this one (`composer-long-paste.fixture.tsx` unless named).
 */
export async function startConversationServer({
  answer: answered,
  fixture = "composer-long-paste.fixture.tsx",
  also,
  turn,
}: {
  answer: string;
  fixture?: string;
  /** What this test's server answers itself, asked first: undefined leaves it to the scene. */
  also?: (request: Request) => Promise<Response | undefined>;
  /**
   * A run this test answers itself, with more than words (a tool call and its result): the events
   * between the run's start and its end, and the messages the thread then holds after the person's.
   * Undefined leaves the run to `answer`.
   */
  turn?: (run: {
    runId: string;
    person: string;
  }) => { events: Record<string, unknown>[]; stored: unknown[] } | undefined;
}): Promise<ConversationServer> {
  let firstRunInCreate = false;
  /** What a streamed run's first words wait on; null while runs go through the gateway. */
  let streamedAfter: Promise<void> | null = null;
  let licenceStatus = false;
  let holdsRuns = false;
  let scene = freshScene();
  let origin = "";
  let minted = 0;
  let seq = 0;
  /** Runs the server started on its own (`serverRun`), for their ids. */
  let served = 0;
  const replay = latch();

  /** A fresh join token, as the runtime hands one out on every run and connect. */
  const credentials = () => {
    minted += 1;
    const joinToken = `join-token-${minted}`;
    scene.tokens.add(joinToken);
    return {
      threadId: THREAD,
      runId: scene.current?.id ?? null,
      joinToken,
      realtime: {
        clientUrl: `${origin.replace("http", "ws")}/client`,
        topic: `thread:${THREAD}`,
      },
    };
  };

  function emit(run: Run, fields: Record<string, unknown>) {
    seq += 1;
    const event = {
      ...fields,
      threadId: THREAD,
      runId: run.id,
      run_id: run.id,
      metadata: { cpki_event_id: `event-${seq}`, cpki_event_seq: seq },
    };
    run.events.push(event);
    if (scene.current === run)
      for (const send of scene.listeners) send("ag_ui_event", event);
  }

  /** A run asked for: it answers at once. */
  function start(input: {
    runId: string;
    messages: { id: string; role: string; content?: unknown }[];
  }) {
    const person = input.messages.filter((message) => message.role === "user");
    scene.runs.push(person.at(-1)?.content);
    const run: Run = { id: input.runId, events: [], over: false };
    scene.current = run;
    const messageId = `reply-${run.id}`;
    const last = person.at(-1)?.content;
    const own = turn?.({
      runId: run.id,
      person: typeof last === "string" ? last : JSON.stringify(last ?? ""),
    });
    if (own) {
      scene.stored = [...person.slice(-1), ...own.stored];
      setTimeout(() => {
        emit(run, { type: "RUN_STARTED" });
        for (const event of own.events) emit(run, event);
        emit(run, { type: "RUN_FINISHED" });
        run.over = true;
        for (const send of scene.listeners)
          send("stream_idle", { latestEventId: `event-${seq}` });
        scene.listeners.clear();
      }, 150);
      return;
    }
    scene.stored = [
      ...person.slice(-1),
      { id: messageId, role: "assistant", content: answered },
    ];
    setTimeout(() => {
      emit(run, { type: "RUN_STARTED" });
      emit(run, { type: "TEXT_MESSAGE_START", messageId, role: "assistant" });
      emit(run, { type: "TEXT_MESSAGE_CONTENT", messageId, delta: answered });
      if (holdsRuns) return;
      emit(run, { type: "TEXT_MESSAGE_END", messageId });
      emit(run, { type: "RUN_FINISHED" });
      run.over = true;
      for (const send of scene.listeners)
        send("stream_idle", { latestEventId: `event-${seq}` });
      scene.listeners.clear();
    }, 150);
  }

  /**
   * A run streamed on its own request, as the runtime streams it in `sse` mode: started at once,
   * its first words once `firstWords` settles, then finished.
   */
  function streamedRun(
    input: {
      runId: string;
      threadId?: string;
      messages: { id: string; role: string; content?: unknown }[];
    },
    firstWords: Promise<void>,
  ): Response {
    const person = input.messages.filter((message) => message.role === "user");
    scene.runs.push(person.at(-1)?.content);
    const messageId = `reply-${input.runId}`;
    scene.stored = [
      ...person.slice(-1),
      { id: messageId, role: "assistant", content: answered },
    ];
    const ids = { threadId: input.threadId ?? THREAD, runId: input.runId };
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: Record<string, unknown>) =>
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ ...event, ...ids })}\n\n`),
          );
        send({ type: "RUN_STARTED" });
        await firstWords;
        send({ type: "TEXT_MESSAGE_START", messageId, role: "assistant" });
        send({ type: "TEXT_MESSAGE_CONTENT", messageId, delta: answered });
        send({ type: "TEXT_MESSAGE_END", messageId });
        send({ type: "RUN_FINISHED" });
        controller.close();
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
  }

  async function joined(send: Send, params: Record<string, unknown>) {
    await replay.wait();
    const run = scene.current;
    const mode = params.stream_mode === "run" ? "run" : "connect";
    if (!run) {
      send("replay_complete", { latestEventId: null });
      send("stream_idle", { latestEventId: null });
      return;
    }
    for (const event of run.events) send("ag_ui_event", event);
    if (mode === "connect")
      send("replay_complete", { latestEventId: `event-${seq}` });
    if (run.over) {
      send("stream_idle", { latestEventId: `event-${seq}` });
      return;
    }
    scene.listeners.add(send);
  }

  const json = (body: unknown, status = 200) =>
    Response.json(body, {
      status,
      headers: { "cache-control": "private, no-store" },
    });

  /** What the server answers at the API's and the runtime's addresses. */
  async function answer(request: Request): Promise<Response | undefined> {
    const own = await also?.(request.clone());
    if (own) return own;
    const path = new URL(request.url).pathname;
    if (path === "/api/copilotkit/info")
      return json({
        version: "fixture",
        agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
        ...(streamedAfter === null
          ? {
              mode: "intelligence",
              intelligence: { wsUrl: `${origin.replace("http", "ws")}/client` },
            }
          : { mode: "sse" }),
        telemetryDisabled: true,
      });
    if (path.endsWith("/connect")) {
      if (!scene.current) return new Response(null, { status: 204 });
      return json(credentials());
    }
    if (path.endsWith("/run")) {
      const run = await request.json();
      scene.posted.push(run);
      if (streamedAfter !== null) return streamedRun(run, streamedAfter);
      start(run);
      return json(credentials());
    }
    if (path === `${ORGANIZATION}/conversations` && request.method === "POST") {
      const asked = (await request.json()) as Record<string, unknown>;
      scene.created.push(asked);
      const conversation = {
        id: CONVERSATION,
        name: BOT.name,
        botIds: [BOT_ID],
        threadId: THREAD,
        active: true,
        lastMessageAt: new Date().toISOString(),
        work: [],
      };
      if (!asked.run) return json({ conversation }, 201);
      // An older server refuses a field it doesn't know: its body is strict.
      if (!firstRunInCreate)
        return json({ detail: "Unknown field: run." }, 400);
      /*
       * In `sse` mode the server's first run (its `api/first-run.ts`) reads the
       * runtime's answer whole: the run's stream, to its end, handed back as `{ error: text }`.
       */
      if (streamedAfter !== null) {
        const text = await streamedRun(
          { ...(asked.run as Parameters<typeof start>[0]), threadId: THREAD },
          streamedAfter,
        ).text();
        return json(
          { conversation, run: { status: 200, body: { error: text } } },
          201,
        );
      }
      start(asked.run as Parameters<typeof start>[0]);
      return json(
        { conversation, run: { status: 200, body: credentials() } },
        201,
      );
    }
    const upload = path.match(/\/conversations\/([^/]+)\/attachments$/);
    if (upload && request.method === "POST") {
      const file = (await request.formData()).get("file") as File;
      const id = `stored-${scene.files.size + scene.removals.length + 1}`;
      scene.uploads.push(file.name);
      const mimeType = file.type || "text/plain";
      scene.files.set(id, {
        name: file.name,
        mimeType,
        bytes: new Uint8Array(await file.arrayBuffer()),
      });
      return json({ id, name: file.name, mimeType, sizeBytes: file.size }, 201);
    }
    const attachment = path.match(/\/attachments\/([^/]+)$/);
    if (attachment) {
      const id = decodeURIComponent(attachment[1] ?? "");
      if (request.method === "DELETE") {
        scene.removals.push(id);
        scene.files.delete(id);
        return new Response(null, { status: 204 });
      }
      const file = scene.files.get(id);
      if (!file) return json({ detail: "No such attachment." }, 404);
      return new Response(new Blob([file.bytes as BlobPart]), {
        headers: { "content-type": file.mimeType },
      });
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
        openbotVersion: "v1.2.14",
      });
    if (path === `${ORGANIZATION}/deployment`)
      return json({
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        firstRunInCreate,
        licenceStatus,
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
    // Which model wrote each reply (listConversationReplyModels): no run here names one.
    if (/\/conversations\/[^/]+\/reply-models$/.test(path))
      return json({ replyModels: [], nextCursor: null });
    if (
      request.method === "GET" &&
      path === `${ORGANIZATION}/conversations/${CONVERSATION}/run-status`
    )
      return json({
        runId: scene.current && !scene.current.over ? scene.current.id : null,
      });
    const ran = path.match(
      new RegExp(
        `^${ORGANIZATION}/conversations/${CONVERSATION}/runs/([^/]+)$`,
      ),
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
      return json({ messages: scene.stored });
    return undefined;
  }

  const script = await bundle(fixture);
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  // The server and the thread's gateway in one: the page, the API, the runtime, and Phoenix's JSON.
  const server = Bun.serve<{ open: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request, bun) {
      const url = new URL(request.url);
      if (request.headers.get("upgrade") === "websocket") {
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
        return (await answer(request)) ?? json({ detail: "Not found." }, 404);
      const theme = url.searchParams.get("theme") ?? "light";
      return new Response(
        `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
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
          if (socket.data.open && socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, topic, event, body]));
        };
        void joined(send, (payload ?? {}) as Record<string, unknown>);
      },
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
  return {
    origin,
    scene: () => scene,
    reset: () => {
      scene = freshScene();
    },
    firstRunInCreate: (on) => {
      firstRunInCreate = on;
    },
    streamed: (firstWords) => {
      streamedAfter = firstWords;
    },
    ownLicence: (on) => {
      licenceStatus = on;
    },
    holdsRuns: (on) => {
      holdsRuns = on;
    },
    finishRun: () => {
      const run = scene.current;
      if (!run || run.over) return;
      emit(run, { type: "TEXT_MESSAGE_END", messageId: `reply-${run.id}` });
      emit(run, { type: "RUN_FINISHED" });
      run.over = true;
      for (const send of scene.listeners)
        send("stream_idle", { latestEventId: `event-${seq}` });
      scene.listeners.clear();
    },
    streamOn: (delta) => {
      const run = scene.current;
      if (!run || run.over) throw new Error("no answer under way");
      const messageId = `reply-${run.id}`;
      emit(run, { type: "TEXT_MESSAGE_CONTENT", messageId, delta });
      // The thread holds the answer as far as it has come, as the runtime stores it.
      scene.stored = scene.stored.map((message) =>
        typeof message === "object" &&
        message !== null &&
        "id" in message &&
        message.id === messageId &&
        "content" in message
          ? { ...message, content: `${message.content}${delta}` }
          : message,
      );
    },
    elsewhere: (text) => {
      // Started as a turn sent from another device: under way, and kept so until `finish`.
      const was = holdsRuns;
      holdsRuns = true;
      const runId = `elsewhere-${Date.now().toString(36)}`;
      start({
        runId,
        messages: [{ id: `said-${runId}`, role: "user", content: text }],
      });
      holdsRuns = was;
      return {
        finish: () => {
          const run = scene.current;
          if (!run || run.id !== runId || run.over) return;
          emit(run, { type: "TEXT_MESSAGE_END", messageId: `reply-${runId}` });
          emit(run, { type: "RUN_FINISHED" });
          run.over = true;
          for (const send of scene.listeners)
            send("stream_idle", { latestEventId: `event-${seq}` });
          scene.listeners.clear();
        },
      };
    },
    serverRun: (events) => {
      served += 1;
      const run: Run = { id: `server-run-${served}`, events: [], over: false };
      scene.current = run;
      emit(run, { type: "RUN_STARTED" });
      for (const event of events) emit(run, event);
      return {
        send: (more) => {
          if (!run.over) for (const event of more) emit(run, event);
        },
        finish: (last = []) => {
          if (run.over) return;
          for (const event of last) emit(run, event);
          emit(run, { type: "RUN_FINISHED" });
          run.over = true;
          if (scene.current !== run) return;
          for (const send of scene.listeners)
            send("stream_idle", { latestEventId: `event-${seq}` });
          scene.listeners.clear();
        },
      };
    },
    holdReplay: () => replay.close(),
    stop: () => server.stop(true),
  };
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(fixture: string): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, fixture)],
    // Imported by the SDK only when a map is drawn, and OpenBot ships none (lib/copilot/a2ui.ts).
    external: ["maplibre-gl"],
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

/** Apply the app's styles for the elements currently drawn in the page. */
export async function styleConversation(page: Page) {
  await style(page);
  await still(page);
}

/** The page as it looks, styled as the app's build styles it, saved as `<dir>/<name>.png`. */
export async function shoot(page: Page, dir: string | undefined, name: string) {
  if (!dir) return;
  await styleConversation(page);
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`) });
}

/** The message box: "Message", or in the new design "Message" and who it goes to. */
export const box = (page: Page) =>
  page.locator('[contenteditable="true"][aria-label^="Message"]');

/** What the box shows. */
export const typed = async (page: Page) => (await box(page).innerText()) ?? "";

/** Send is open once nothing is still uploading. */
export async function sendable(page: Page) {
  await page.waitForFunction(
    () =>
      !(
        document.querySelector(
          '[data-slot="composer-send"]',
        ) as HTMLButtonElement | null
      )?.disabled,
  );
}
