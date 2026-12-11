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

/**
 * A run whose socket stays open but goes silent is found out within seconds, and a run that failed
 * meanwhile is said in the server's own words. A slow run on a healthy socket is left alone.
 *
 * FOUND ON A PERSON'S CLUSTER, through a `kubectl port-forward` that wedged: the connection the run's
 * events came down was held open and passed nothing, heartbeats included, while the run failed on
 * the server (the model provider refused it). Nothing closed the socket, so the page's socket watch
 * (`realtime-trouble.ts`) saw no trouble, and the turn sat on "Thinking" until the 45-second quiet
 * watch asked about it, or until Phoenix's own heartbeat gave up. When it did end, it said "The Bot
 * stopped before it finished" with Carry on, though the server kept the provider's refusal and a
 * reload showed it.
 *
 * Two ways:
 *
 * - `run socket wedged`: the run starts and the page hears RUN_STARTED. Then the socket the run's
 *   events come down is held open and passes nothing either way (heartbeats too) for 66 seconds, as
 *   the wedged forward did, while new connections and the page's requests still reach OpenBot. The
 *   run fails on the server meanwhile, its RUN_ERROR kept with the thread's events. The turn must end
 *   within {@link RECOVERS_WITHIN_MS} of the wedge, in the provider's words, and the next message go.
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
/** How long the wedged forward holds the run's socket before it is killed (66 s on the cluster). */
const WEDGED_MS = 66_000;
/**
 * How soon after the run's socket wedges the turn must have ended. The page probes a socket that
 * has been quiet for 5 s and gives it 5 s to answer (`realtime-trouble.ts`), then asks the server
 * 1 s later: about 11 s, and 15 s leaves room for a busy machine. Before, nothing ended it sooner
 * than Phoenix's heartbeat or the 45-second quiet watch.
 */
const RECOVERS_WITHIN_MS = 15_000;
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
  /** Join tokens asked for after the run started (`/connect`, `join-tokens`): rejoins and asks. */
  asks: { at: number; path: string }[];
  /** The second run: answered at once and finished. */
  second: boolean;
};
let scene: Scene;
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
    if (scene.runId) scene.asks.push({ at: Date.now(), path: "connect" });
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
    if (scene.runId) scene.asks.push({ at: Date.now(), path: "join-tokens" });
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
  const built = await Bun.build({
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
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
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
      const font = join(figtree, path.split("/").pop() ?? "");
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
  // The app's real quiet period and ask times: no `quietMs`.
  await page.goto(`${origin}/channel/${CONVERSATION}`);
  const box = page.getByRole("textbox", { name: "Message" });
  await box.waitFor({ timeout: 15_000 });
  await box.click();
  await page.keyboard.type(FIRST);
  await page.getByRole("button", { name: "Send message" }).click();
  const until = Date.now() + 15_000;
  while (scene.listeners.size === 0 && Date.now() < until) await sleep(20);
  expect(scene.listeners.size).toBe(1);
  await stopButton(page).waitFor({ timeout: 10_000 });
  return box;
}

describe.skipIf(!asked)("a run whose socket goes silent", () => {
  for (const engine of engines) {
    test(`ends within seconds in the server's words when its socket wedges, in ${engine}`, async () => {
      scene = freshScene("run socket wedged");
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const page = await browser.newPage({
        viewport: { width: 1280, height: 900 },
        reducedMotion: "reduce",
      });
      page.on("pageerror", (error) => console.error(error));
      let killed: ReturnType<typeof setTimeout> | undefined;
      try {
        const box = await start(page);

        // The run's socket wedges: held open, nothing passes either way, heartbeats included.
        const wedged = [...scene.sockets];
        for (const socket of wedged) socket.data.wedged = true;
        const wedgedAt = Date.now();
        // The forward is killed 66 s on, as the cluster's watchdog killed it.
        killed = setTimeout(() => {
          for (const socket of wedged) socket.terminate();
        }, WEDGED_MS);
        // The run fails on the server while this page can't hear it; the thread keeps its RUN_ERROR.
        await sleep(200);
        emit({ type: "RUN_ERROR", message: REFUSAL });
        scene.over = true;
        scene.outcome = "failed";
        for (const listener of scene.listeners)
          listener.send("stream_idle", {
            latestEventId: `event-${scene.events.length - 1}`,
          });

        // The turn ends: Stop goes, and "Thinking" with it.
        let endedMs: number | null = null;
        try {
          await stopButton(page).waitFor({
            state: "detached",
            timeout: WEDGED_MS + 10_000,
          });
          endedMs = Date.now() - wedgedAt;
        } catch {
          endedMs = null;
        }
        // Whatever ended it has had its moment to say how.
        await sleep(1_000);
        const shown = await reads(page);
        console.info(
          `[${engine}] wedged: turn ended ${endedMs === null ? "NEVER" : `${endedMs}ms`} after the socket wedged; page reads: …${shown.slice(-300)}`,
        );

        // The next message is sent, not queued.
        await box.click();
        await page.keyboard.type(NEXT);
        await page.getByRole("button", { name: "Send message" }).click();
        const sentBy = Date.now() + 10_000;
        while (scene.runs.length < 2 && Date.now() < sentBy) await sleep(50);
        const queued = await page
          .getByRole("button", { name: `Remove queued message: ${NEXT}` })
          .count();

        expect(endedMs).not.toBeNull();
        expect(endedMs ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
          RECOVERS_WITHIN_MS,
        );
        // The server's own words, not the notice for a run whose end nobody kept.
        expect(shown).toContain(REFUSAL);
        expect(shown).not.toContain(RUN_ENDED_UNHEARD);
        expect(scene.runs.length).toBe(2);
        expect(queued).toBe(0);
      } finally {
        clearTimeout(killed);
        await page.close();
      }
    }, 180_000);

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
        await stopButton(page).waitFor({ state: "detached", timeout: 10_000 });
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
