import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { RUN_ENDED_UNHEARD } from "@/lib/copilot/quiet-run";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { WAIT_WITHIN_MS, waitUntil } from "../../tests/support/wait-until";
import { browserBuild } from "./browser-bundle";

/**
 * A run whose socket stays open but goes silent is found out within seconds, and a run that failed
 * meanwhile is said in the server's own words. A slow run on a healthy socket is left alone.
 *
 * FOUND ON A PERSON'S CLUSTER, through a `kubectl port-forward` that wedged: the connection the run's
 * events came down was held open and passed nothing, heartbeats included, while the run failed on
 * the server (the model provider refused it). Nothing closed the socket, so the page's socket watch
 * (`realtime-trouble.ts`) saw no trouble, and the turn sat on "Thinking" until the 45-second quiet
 * watch asked about it, or until Phoenix's own heartbeat gave up. When it did end, it said "The Bot
 * stopped before it finished" with Continue, though the server kept the provider's refusal and a
 * reload showed it.
 *
 * Two ways:
 *
 * - `run socket wedged`: the run starts and the page hears RUN_STARTED. Then the socket the run's
 *   events come down is held open and passes nothing either way (heartbeats too), as the wedged
 *   forward did, while new connections and the page's requests still reach OpenBot. The run fails on
 *   the server meanwhile, its RUN_ERROR kept with the thread's events. The turn must end in the
 *   provider's words, found out by the page's probe while the wedged socket is still open (the quiet
 *   watch is set out of reach, {@link QUIET_OUT_OF_REACH_MS}), and the next message go.
 * - `slow but healthy`: the Bot writes, then thinks for {@link THINKS_MS} with nothing sent (longer
 *   than the page's socket probe, shorter than the quiet watch), then finishes. Its socket answers
 *   as a healthy one does. Nothing may interrupt it: no notice, no join again, Stop up throughout.
 *
 * Real Chromium, the real conversation and the app's runtime client in Intelligence mode
 * (run-ended-unheard.fixture.tsx), against a server here that plays the runtime and the thread's
 * gateway at their addresses (a join token opens one socket, once; a join replays the thread's kept
 * events past `last_seen_event_id`), at the app's real quiet period and ask times.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/wedged-run-socket-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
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

const FIRST = "what's up";
const NEXT = "are you there";
/** What the model provider said, as the run's RUN_ERROR keeps it. */
const REFUSAL =
  "Your model provider turned down the request. Try again, or ask an admin if it keeps happening.";
/** The wedged test's own timeout. */
const WEDGED_TEST_MS = 180_000;
/**
 * The quiet watch's period here: past the test's own timeout, so it can never be what ended a turn.
 * The page probes a socket that has been quiet for 5 s, gives it 5 s to answer
 * (`realtime-trouble.ts`), then asks the server: so a turn that ends at all, with the wedged socket
 * still open and the quiet watch out of reach, was ended by the probe. That is proved by its cause
 * rather than by timing it against the real clock (tests/real-clock-bounds.test.ts). Before the
 * fix, nothing ended it short of Phoenix's heartbeat or the 45-second quiet watch.
 */
const QUIET_OUT_OF_REACH_MS = 10 * WEDGED_TEST_MS;
/** How long the slow Bot thinks with nothing sent: past the probe, short of the quiet watch. */
const THINKS_MS = 25_000;
const BEFORE_THOUGHT = "Let me think about that.";
const AFTER_THOUGHT = " Here is what I found.";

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
type Listener = { send: Send; socket: unknown };
type SocketData = { open: boolean; wedged: boolean; token: string };
type ServerSocket = {
  data: SocketData;
  readyState: number;
  send: (data: string) => unknown;
  terminate: () => void;
};

type Way = "run socket wedged" | "slow but healthy";

type Scene = {
  way: Way;
  runId: string | null;
  runs: { at: number; text: string }[];
  messages: unknown[];
  /** The run's events as the thread keeps them, in order: what a join replays. */
  events: Record<string, unknown>[];
  /** Whether the first run is over on the server. */
  over: boolean;
  outcome: "failed" | "succeeded" | null;
  listeners: Set<Listener>;
  sockets: Set<ServerSocket>;
  tokens: Set<string>;
  /**
   * Join tokens asked for after the run started (`/connect`, `join-tokens`): rejoins and asks, each
   * with how many wedged sockets the page still held open when it asked.
   */
  asks: { at: number; path: string; wedgedOpen: number }[];
  /** The second run: answered at once and finished. */
  second: boolean;
};
let scene: Scene;
/** A join token asked for, noted with the wedged sockets the page still holds open. */
function noteAsk(path: string) {
  if (!scene.runId) return;
  const wedgedOpen = [...scene.sockets].filter(
    (socket) => socket.data.wedged,
  ).length;
  scene.asks.push({ at: Date.now(), path, wedgedOpen });
}
const freshScene = (way: Way): Scene => ({
  way,
  runId: null,
  runs: [],
  messages: [],
  events: [],
  over: false,
  outcome: null,
  listeners: new Set(),
  sockets: new Set(),
  tokens: new Set(),
  asks: [],
  second: false,
});

/** Keep an event of the run, numbered as the gateway numbers it, and send it to every listener. */
function emit(fields: Record<string, unknown>) {
  const seq = scene.events.length;
  const runId = scene.runId ?? "run";
  const kept = {
    ...fields,
    threadId: THREAD,
    runId,
    run_id: runId,
    metadata: { cpki_event_id: `event-${seq}`, cpki_event_seq: seq },
  };
  scene.events.push(kept);
  for (const listener of scene.listeners) listener.send("ag_ui_event", kept);
}

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/** A channel joined to the thread: sent what it has not seen of the run, then what comes. */
function joined(listener: Listener, params: Record<string, unknown>) {
  const mode = params.stream_mode === "run" ? "run" : "connect";
  if (!scene.runId) {
    listener.send("replay_complete", { latestEventId: null });
    listener.send("stream_idle", { latestEventId: null });
    return;
  }
  if (scene.second) {
    // The second run answers at once, whole.
    const runId = scene.runId;
    const at = (seq: number, fields: Record<string, unknown>) => ({
      ...fields,
      threadId: THREAD,
      runId,
      run_id: runId,
      metadata: { cpki_event_id: `second-${seq}`, cpki_event_seq: seq },
    });
    listener.send("ag_ui_event", at(0, { type: "RUN_STARTED" }));
    listener.send(
      "ag_ui_event",
      at(1, {
        type: "TEXT_MESSAGE_START",
        messageId: "reply-2",
        role: "assistant",
      }),
    );
    listener.send(
      "ag_ui_event",
      at(2, {
        type: "TEXT_MESSAGE_CONTENT",
        messageId: "reply-2",
        delta: "Here.",
      }),
    );
    listener.send(
      "ag_ui_event",
      at(3, { type: "TEXT_MESSAGE_END", messageId: "reply-2" }),
    );
    listener.send("ag_ui_event", at(4, { type: "RUN_FINISHED" }));
    listener.send("stream_idle", { latestEventId: "second-4" });
    return;
  }
  const seen =
    mode === "connect" &&
    typeof params.last_seen_event_id === "string" &&
    /^event-(\d+)$/.exec(params.last_seen_event_id);
  const after = seen ? Number(seen[1]) : -1;
  if (mode === "run" && scene.events.length === 0)
    emit({ type: "RUN_STARTED" });
  // What the page has already seen is not sent again, as the gateway skips past its last seen id.
  for (const kept of scene.events.slice(after + 1))
    listener.send("ag_ui_event", kept);
  const latest = scene.events.length
    ? `event-${scene.events.length - 1}`
    : null;
  if (mode === "connect")
    listener.send("replay_complete", { latestEventId: latest });
  if (scene.over) {
    listener.send("stream_idle", { latestEventId: latest });
    return;
  }
  scene.listeners.add(listener);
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

/** Whether the latest run is over on the server. */
const over = () => scene.over || scene.second;
const outcome = () => (scene.second ? "succeeded" : scene.outcome);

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
    noteAsk("connect");
    if (!scene.runId) return new Response(null, { status: 204 });
    return json(credentials());
  }
  if (path.endsWith("/run")) {
    const input = (await request.json()) as {
      runId: string;
      messages: { role?: string; content?: unknown }[];
    };
    const users = input.messages.filter((message) => message.role === "user");
    const last = users[users.length - 1];
    scene.runs.push({ at: Date.now(), text: String(last?.content ?? "") });
    scene.runId = input.runId;
    scene.messages = users;
    if (scene.runs.length > 1) scene.second = true;
    return json(credentials());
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
        id: "atai",
        name: "Sam Rivera",
        email: "sam.rivera@northwind.example",
        role: "member",
      }),
      openbotVersion: "v1.2.15",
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
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`) {
    noteAsk("join-tokens");
    return json(
      {
        ...credentials(),
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        runId: over() ? null : scene.runId,
        lastRun: scene.runId
          ? {
              id: scene.runId,
              outcome: outcome(),
              endedAt: over() ? new Date().toISOString() : null,
            }
          : null,
      },
      201,
    );
  }
  const ran = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/${CONVERSATION}/runs/([^/]+)$`),
  );
  if (ran)
    return json({
      run: {
        id: decodeURIComponent(ran[1] ?? ""),
        outcome: outcome(),
        endedAt: over() ? new Date().toISOString() : null,
      },
    });
  if (/\/threads\/[^/]+\/messages$/.test(path)) {
    const replies = scene.second
      ? [{ id: "reply-2", role: "assistant", content: "Here." }]
      : scene.way === "slow but healthy" && scene.over
        ? [
            {
              id: "reply-1",
              role: "assistant",
              content: BEFORE_THOUGHT + AFTER_THOUGHT,
            },
          ]
        : [];
    return json({ messages: [...scene.messages, ...replies] });
  }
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

type Frame = [string | null, string | null, string, string, unknown];

const browsers = new Map<string, Browser>();
let server: ReturnType<typeof Bun.serve> | undefined;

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
        if (!scene.tokens.has(token))
          return new Response("forbidden", { status: 403 });
        scene.tokens.delete(token);
        return bun.upgrade(request, {
          data: { open: true, wedged: false, token },
        })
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
      open(socket) {
        scene.sockets.add(socket as unknown as ServerSocket);
      },
      close(socket) {
        socket.data.open = false;
        scene.sockets.delete(socket as unknown as ServerSocket);
        for (const listener of [...scene.listeners])
          if (listener.socket === socket) scene.listeners.delete(listener);
      },
      message(socket, message) {
        // A wedged forward passes nothing either way, heartbeats included.
        if (socket.data.wedged) return;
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
        const params = (payload ?? {}) as Record<string, unknown>;
        const send: Send = (event, body) => {
          if (
            socket.data.open &&
            !socket.data.wedged &&
            socket.readyState === 1
          )
            socket.send(JSON.stringify([joinRef, null, topic, event, body]));
        };
        joined({ send, socket }, params);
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

const stopButton = (page: Page) =>
  page.getByRole("button", { name: "Stop the Bot" });

/** The conversation's words as they read, in one line. */
const reads = async (page: Page) =>
  (await page.locator("main").last().innerText()).replace(/\s+/g, " ");

/** Open the conversation and send the first message, and wait until the run is heard starting. */
async function start(page: Page) {
  // The socket probe's real times, and the quiet watch past the test's own timeout, so a turn that
  // ends at all was ended by the probe finding the socket wedged, not by the 45-second watch.
  await page.goto(
    `${origin}/channel/${CONVERSATION}?quietMs=${QUIET_OUT_OF_REACH_MS}`,
  );
  const box = page.getByRole("textbox", { name: "Message" });
  await box.waitFor({ timeout: 15_000 });
  await box.click();
  await page.keyboard.type(FIRST);
  await page.getByRole("button", { name: "Send message" }).click();
  await waitUntil(
    () => scene.listeners.size > 0,
    "the page to join the run it started",
    { every: 20 },
  );
  expect(scene.listeners.size).toBe(1);
  await stopButton(page).waitFor();
  return box;
}

describe.skipIf(!asked)("a run whose socket goes silent", () => {
  for (const engine of engines) {
    test(
      `ends within seconds in the server's words when its socket wedges, in ${engine}`,
      async () => {
        scene = freshScene("run socket wedged");
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width: 1280, height: 900 },
          reducedMotion: "reduce",
        });
        page.on("pageerror", (error) => console.error(error));
        let wedged: ServerSocket[] = [];
        try {
          const box = await start(page);

          // The run's socket wedges: held open, nothing passes either way, heartbeats included. It is
          // never let go here (the cluster's watchdog killed it 66 s on), so its end can't end the turn.
          wedged = [...scene.sockets];
          for (const socket of wedged) socket.data.wedged = true;
          const asksBefore = scene.asks.length;
          // The run fails on the server while this page can't hear it; the thread keeps its RUN_ERROR.
          emit({ type: "RUN_ERROR", message: REFUSAL });
          scene.over = true;
          scene.outcome = "failed";
          for (const listener of scene.listeners)
            listener.send("stream_idle", {
              latestEventId: `event-${scene.events.length - 1}`,
            });

          // The turn ends, in the server's words: Stop goes, and "Thinking" with it. With the quiet
          // watch out of reach, a turn the probe doesn't end fails here at the shared wait's deadline,
          // well inside the test's.
          await stopButton(page).waitFor({
            state: "detached",
            timeout: WAIT_WITHIN_MS,
          });
          await page
            .getByText(REFUSAL)
            .first()
            .waitFor({ timeout: WAIT_WITHIN_MS });
          const shown = await reads(page);
          const asked = scene.asks.slice(asksBefore);
          console.info(
            `[${engine}] wedged: asks after the wedge: ${JSON.stringify(asked)}; page reads: …${shown.slice(-300)}`,
          );

          // The next message is sent, not queued.
          await box.click();
          await page.keyboard.type(NEXT);
          await page.getByRole("button", { name: "Send message" }).click();
          await waitUntil(
            () => scene.runs.length >= 2,
            () =>
              `the next message to start a run (${scene.runs.length} so far)`,
            { every: 50 },
          );
          const queued = await page
            .getByRole("button", { name: `Remove queued message: ${NEXT}` })
            .count();

          // Found out by the page's probe, while the wedged socket was still open: the page asked the
          // server with it held, rather than after Phoenix's heartbeat had given up and closed it.
          expect(asked.length).toBeGreaterThan(0);
          expect(asked[0]?.wedgedOpen).toBe(wedged.length);
          // The server's own words, not the notice for a run whose end nobody kept.
          expect(shown).not.toContain(RUN_ENDED_UNHEARD);
          expect(scene.runs.length).toBe(2);
          expect(queued).toBe(0);
        } finally {
          for (const socket of wedged) socket.terminate();
          await page.close();
        }
      },
      WEDGED_TEST_MS,
    );

    test(`leaves a slow run on a healthy socket alone, in ${engine}`, async () => {
      scene = freshScene("slow but healthy");
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const page = await browser.newPage({
        viewport: { width: 1280, height: 900 },
        reducedMotion: "reduce",
      });
      page.on("pageerror", (error) => console.error(error));
      try {
        await start(page);
        emit({
          type: "TEXT_MESSAGE_START",
          messageId: "reply-1",
          role: "assistant",
        });
        emit({
          type: "TEXT_MESSAGE_CONTENT",
          messageId: "reply-1",
          delta: BEFORE_THOUGHT,
        });
        const thinkingFrom = Date.now();
        const asksBefore = scene.asks.length;

        // The Bot thinks, with nothing sent; its socket answers as a healthy one does.
        const until = thinkingFrom + THINKS_MS;
        let stopGone = false;
        // Clock-bound on purpose: a hold proving a run that thinks quietly for THINKS_MS on a healthy
        // socket keeps Stop up the whole time; it never waits for anything to happen.
        while (Date.now() < until) {
          if ((await stopButton(page).count()) === 0) stopGone = true;
          await sleep(500);
        }
        const asksWhileThinking = scene.asks.slice(asksBefore);
        const socketsWhileThinking = scene.sockets.size;

        emit({
          type: "TEXT_MESSAGE_CONTENT",
          messageId: "reply-1",
          delta: AFTER_THOUGHT,
        });
        emit({ type: "TEXT_MESSAGE_END", messageId: "reply-1" });
        emit({ type: "RUN_FINISHED" });
        scene.over = true;
        scene.outcome = "succeeded";
        await stopButton(page).waitFor({ state: "detached" });
        await sleep(1_000);
        const shown = await reads(page);
        console.info(
          `[${engine}] slow: Stop gone while thinking: ${stopGone}; asks while thinking: ${JSON.stringify(asksWhileThinking)}; page reads: …${shown.slice(-200)}`,
        );

        // Not interrupted: Stop stayed up, nothing was asked or joined again, one socket all along.
        expect(stopGone).toBe(false);
        expect(asksWhileThinking).toEqual([]);
        expect(socketsWhileThinking).toBe(1);
        expect(shown).toContain(`${BEFORE_THOUGHT}${AFTER_THOUGHT}`);
        expect(shown).not.toContain(RUN_ENDED_UNHEARD);
      } finally {
        await page.close();
      }
    }, 120_000);
  }
});
