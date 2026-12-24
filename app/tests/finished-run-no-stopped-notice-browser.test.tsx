import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { RUN_ENDED_UNHEARD, RUN_UNREACHABLE } from "@/lib/copilot/quiet-run";
import {
  atTestEnd,
  endWaitsAfterAll,
  waitUntil,
} from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { addStyle } from "./page-style";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A run the server says finished is never said to have stopped, however late its stored copy is;
 * a run that stopped part way still is. In a real browser, at a phone's width.
 *
 * FOUND BY THE NIGHTLY SOAK against Intelligence staging (the
 * rejoin leg, `hidden, slow network`, in WebKit). The page was hidden mid-reply, its sockets dropped,
 * and shown again with no socket able to connect for six seconds. The page joined the thread again,
 * the reply streamed in to its end, and the run finished. The page then read the reply back from the
 * stored thread to check it, and the store was behind: Intelligence writes a finished run's message
 * as it projects the run's events, and staging held 3,352 of the reply's 5,117 characters when the
 * run ended and all of it only nine seconds later. The page's four reads took six seconds, so the
 * stored copy was never whole, and a reply that was whole on screen ended "The Bot stopped before it
 * finished. What it saved is shown here." with Continue, on a run the server said had succeeded.
 *
 * Two ways, each a run that goes on while the page is hidden, its socket dropped, shown again with
 * no network, and the network back six seconds later (the soak's way):
 *
 * - `run ends while the network is gone`: the page hears nothing of the end, and asks the server.
 * - `run ends after the network is back`: the soak's timing. The page joins again and hears the end.
 *
 * The real conversation is drawn in the app's frame (run-ended-unheard.fixture.tsx), with the app's
 * runtime client in Intelligence mode. The thread's gateway is a Phoenix socket served here that takes
 * each join token once, as Intelligence's does. The stored thread trails the run by
 * {@link STORE_LAG_MS}, as staging's did. The page's sockets are dropped and blocked from inside the
 * page, as the soak does it.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/finished-run-no-stopped-notice-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, as CI runs it. With
 * OPENBOT_APP_SHOTS=<dir> each ending is saved as finished-notice-<case>-<engine>.png.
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

const ASKED = "Write me the long reply";
/** The reply as the thread stores it: one paragraph, so it reads back as one line of text. */
const WHOLE = Array.from(
  { length: 12 },
  (_, part) =>
    `Part ${part + 1} of 12: the Bot keeps writing while the page loses its socket and finds it again.`,
).join(" ");
/** The reply in the pieces the Bot streamed it in, about twelve characters each, in order. */
const PIECES = (() => {
  const pieces: string[] = [];
  for (let at = 0; at < WHOLE.length; at += 12)
    pieces.push(WHOLE.slice(at, at + 12));
  return pieces;
})();
/** The pieces written before the socket goes. */
const BEFORE_DROP = 10;
/** How long a hidden page is away, as the soak has it. */
const AWAY_MS = 3_000;
/** How long the network stays gone after the page is shown again: past its wake ask, as the soak. */
const SLOW_NETWORK_MS = 6_000;
/**
 * How far the stored thread trails the run: a piece written now is in the stored message this long
 * later. Staging held the whole reply nine seconds after the run ended; past the page's reads.
 */
const STORE_LAG_MS = 12_000;
/** The quiet period the page watches with: the page's own asks, not the quiet watch, end the turn. */
const QUIET_MS = 30_000;

/**
 * How the stored thread takes in a run's reply: each piece is in it `lagMs` after it was written,
 * and no sooner than `pieceMs` after the piece before it (a store working through a backlog, as
 * Intelligence projects a run's events one after another).
 */
type Store = { lagMs: number; pieceMs: number };
/** Every piece {@link STORE_LAG_MS} after it was written, as staging's trailed the run. */
const TRAILING: Store = { lagMs: STORE_LAG_MS, pieceMs: 0 };
/**
 * A store working through the run's pieces a little slower than the Bot wrote them: part way through
 * the reply, and more of it than the page drew, for the first ten seconds after the run ends.
 */
const CATCHING_UP: Store = { lagMs: 0, pieceMs: 120 };
/** A store with every piece the moment it is written. */
const UP_TO_DATE: Store = { lagMs: 0, pieceMs: 0 };

/**
 * The cases. Each is when the run ends (or stops) against the page's way back, by how fast the Bot
 * writes: about six seconds after the socket goes (while the network is still gone), or about
 * thirteen (after it is back). `burst`: the Bot waits at {@link BEFORE_DROP} pieces until the socket
 * goes, then writes the rest in half a second, so the run is over before the page asks about it.
 * `mute`: the gateway stops sending to the page's socket and leaves it open, so the page only asks
 * once it is shown again.
 */
type Case = {
  name: string;
  pieceMs: number;
  stopsAt: number | null;
  store: Store;
  burst?: boolean;
  mute?: boolean;
};
const CASES: readonly Case[] = [
  {
    name: "run ends while the network is gone",
    pieceMs: 70,
    stopsAt: null,
    store: TRAILING,
  },
  {
    name: "run ends after the network is back",
    pieceMs: 150,
    stopsAt: null,
    store: TRAILING,
  },
  {
    name: "run stops part way while the network is gone",
    pieceMs: 70,
    stopsAt: 40,
    store: TRAILING,
  },
  /*
   * THE STORE HOLDS MORE THAN THE PAGE DREW, AND NOT ALL OF IT. The run is over when the page asks
   * (its socket found gone, or the page shown again), so the page reads the reply back from the
   * store, which holds more than the page drew and less than the Bot wrote.
   */
  {
    name: "run ends before the page asks, store catching up",
    pieceMs: 70,
    stopsAt: null,
    store: CATCHING_UP,
    burst: true,
  },
  {
    name: "run ends before the page is shown, store catching up",
    pieceMs: 70,
    stopsAt: null,
    store: CATCHING_UP,
    burst: true,
    mute: true,
  },
  // The same read-back with the store up to date: the reply is the stored one, at once, as before.
  {
    name: "run ends before the page asks, store up to date",
    pieceMs: 70,
    stopsAt: null,
    store: UP_TO_DATE,
    burst: true,
  },
];

/** The window widths each case runs at: a phone's, and a laptop's. */
const WIDTHS = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
] as const;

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
type Listener = { send: Send; floor: number; socket: unknown };

/** The run on the server, and the gateway's view of it. */
type Scene = {
  runId: string | null;
  messages: unknown[];
  /** How fast the Bot writes, and the piece it stops at without finishing (null: it finishes). */
  pieceMs: number;
  stopsAt: number | null;
  store: Store;
  /** The Bot waits at {@link BEFORE_DROP} pieces until `released`, then writes the rest at once. */
  burst: boolean;
  released: boolean;
  /** The pieces the Bot has written so far, whoever is listening, and when each was written. */
  written: number;
  writtenAt: number[];
  finished: boolean;
  /** The run stopped part way on the server (its server went), with no end sent. */
  stopped: boolean;
  /** When the run finished or stopped. */
  endedAt: number | null;
  /** Channels joined to the run, each with the highest event number already sent to it. */
  listeners: Set<Listener>;
  /** Every join token handed out, by when, and whether a socket has opened with it. */
  tokens: Map<string, { at: number; used: boolean }>;
  /** The channel joins the gateway took, each with when. */
  joins: { at: number; mode: string }[];
};
const freshScene = (of: Case): Scene => ({
  runId: null,
  messages: [],
  pieceMs: of.pieceMs,
  stopsAt: of.stopsAt,
  store: of.store,
  burst: of.burst === true,
  released: false,
  written: 0,
  writtenAt: [],
  finished: false,
  stopped: false,
  endedAt: null,
  listeners: new Set(),
  tokens: new Map(),
  joins: [],
});
/** Whether the run is over on the server, finished or stopped. */
const over = (scene: Scene) => scene.finished || scene.stopped;
/** The reply as the stored thread holds it now: see {@link Store}. */
const stored = (scene: Scene) => {
  const { lagMs, pieceMs } = scene.store;
  const now = Date.now();
  let held = 0;
  let last = Number.NEGATIVE_INFINITY;
  for (const at of scene.writtenAt) {
    last = Math.max(at + lagMs, last + pieceMs);
    if (last > now) break;
    held += 1;
  }
  return PIECES.slice(0, held).join("");
};

const ANSWER = "answer";
const STARTED = 0;
const OPENED = 1;
const pieceSeq = (index: number) => 2 + index;
const ENDED = pieceSeq(PIECES.length);
const FINISHED = ENDED + 1;

/** An AG-UI event of the run, numbered as the gateway numbers a run's events. */
function event(scene: Scene, seq: number, fields: Record<string, unknown>) {
  const runId = scene.runId ?? "run";
  return {
    ...fields,
    threadId: THREAD,
    runId,
    run_id: runId,
    metadata: { cpki_event_id: `event-${seq}`, cpki_event_seq: seq },
  };
}
const piece = (scene: Scene, index: number) =>
  event(scene, pieceSeq(index), {
    type: "TEXT_MESSAGE_CONTENT",
    messageId: ANSWER,
    delta: PIECES[index],
  });

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * The gateway stops sending anything to the sockets joined now, and leaves them open: a socket gone
 * quiet, which the page can't tell from a run with nothing to say. Its heartbeats are still answered.
 */
function mute(scene: Scene): number {
  const muted = [...scene.listeners];
  for (const listener of muted) {
    (listener.socket as { data: { open: boolean } }).data.open = false;
    scene.listeners.delete(listener);
  }
  return muted.length;
}

/** Send a listener every event of the run past what it has had, in order. */
function catchUp(scene: Scene, listener: Listener) {
  if (listener.floor < STARTED)
    listener.send(
      "ag_ui_event",
      event(scene, STARTED, { type: "RUN_STARTED" }),
    );
  if (listener.floor < OPENED)
    listener.send(
      "ag_ui_event",
      event(scene, OPENED, {
        type: "TEXT_MESSAGE_START",
        messageId: ANSWER,
        role: "assistant",
      }),
    );
  for (let index = 0; index < scene.written; index += 1)
    if (pieceSeq(index) > listener.floor)
      listener.send("ag_ui_event", piece(scene, index));
  listener.floor = Math.max(listener.floor, pieceSeq(scene.written - 1));
  if (scene.finished) {
    if (listener.floor < ENDED)
      listener.send(
        "ag_ui_event",
        event(scene, ENDED, { type: "TEXT_MESSAGE_END", messageId: ANSWER }),
      );
    if (listener.floor < FINISHED)
      listener.send(
        "ag_ui_event",
        event(scene, FINISHED, { type: "RUN_FINISHED" }),
      );
    listener.floor = FINISHED;
  }
}

/**
 * The Bot writing its reply, piece by piece, to every channel joined to the run. A run that stops
 * part way just stops: its server went, and no end is sent.
 */
async function write(scene: Scene) {
  while (scene.written < PIECES.length) {
    if (scene.written === scene.stopsAt) {
      scene.stopped = true;
      scene.endedAt = Date.now();
      return;
    }
    const index = scene.written;
    scene.written += 1;
    scene.writtenAt.push(Date.now());
    for (const listener of scene.listeners)
      if (pieceSeq(index) > listener.floor) {
        listener.floor = pieceSeq(index);
        listener.send("ag_ui_event", piece(scene, index));
      }
    // unbounded: the stand-in Bot held until the test lets it go on; it holds no test's wait.
    while (scene.burst && scene.written === BEFORE_DROP && !scene.released)
      await sleep(10);
    await sleep(scene.burst && scene.released ? 5 : scene.pieceMs);
  }
  scene.finished = true;
  scene.endedAt = Date.now();
  for (const listener of scene.listeners) {
    catchUp(scene, listener);
    listener.send("stream_idle", { latestEventId: `event-${FINISHED}` });
  }
}

/** The number in an event id the page last saw, or -1 for none. */
function seenUpTo(cursor: unknown): number {
  const match =
    typeof cursor === "string" ? /^event-(\d+)$/.exec(cursor) : null;
  return match ? Number(match[1]) : -1;
}

/** What the gateway sends a channel joined to the thread: what the page missed, then the run live. */
function joined(
  scene: Scene,
  listener: Listener,
  params: Record<string, unknown>,
) {
  const mode = params.stream_mode === "run" ? "run" : "connect";
  if (!scene.runId) {
    listener.send("replay_complete", { latestEventId: null });
    listener.send("stream_idle", { latestEventId: null });
    return;
  }
  listener.floor = mode === "run" ? -1 : seenUpTo(params.last_seen_event_id);
  catchUp(scene, listener);
  if (mode === "connect")
    listener.send("replay_complete", {
      latestEventId: `event-${Math.max(listener.floor, 0)}`,
    });
  if (over(scene)) {
    listener.send("stream_idle", {
      latestEventId: `event-${Math.max(listener.floor, 0)}`,
    });
    return;
  }
  scene.listeners.add(listener);
}

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/**
 * One test's stage: its run on the server, and a server of its own on its own port (the page, the
 * API's and the runtime's answers, and the thread's gateway). Each test has its own, so the tests run
 * side by side (`describe.concurrent`) without reading or resetting each other's run.
 */
type Stage = { origin: string; scene: Scene; stop: () => Promise<void> };

/** A fresh join token, as the runtime hands one out on every run, connect and join-token ask. */
const credentials = ({ origin, scene }: Stage) => {
  // Every token handed out is kept, so the next is one past their count.
  const joinToken = `join-token-${scene.tokens.size + 1}`;
  scene.tokens.set(joinToken, { at: Date.now(), used: false });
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

/** What the server answers at the API's and the runtime's addresses. */
async function answer(
  request: Request,
  stage: Stage,
): Promise<Response | undefined> {
  const { origin, scene } = stage;
  const path = new URL(request.url).pathname;
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "intelligence",
      intelligence: { wsUrl: `${origin.replace("http", "ws")}/client` },
      telemetryDisabled: true,
    });
  // Joining the thread: nothing to join before the first run.
  if (path.endsWith("/connect")) {
    if (!scene.runId) return new Response(null, { status: 204 });
    return json(credentials(stage));
  }
  // The person's message starts the run, and the Bot writes its reply.
  if (path.endsWith("/run")) {
    const input = (await request.json()) as {
      runId: string;
      messages: unknown[];
    };
    scene.runId = input.runId;
    scene.messages = input.messages.filter(
      (message) => (message as { role?: string }).role === "user",
    );
    setTimeout(() => void write(scene), 300);
    return json(credentials(stage));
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
      openbotVersion: "v1.2.8",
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
  // Whether the conversation has a run going: the run, until it finishes or stops.
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`)
    return json(
      {
        ...credentials(stage),
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        runId: over(scene) ? null : scene.runId,
      },
      201,
    );
  /*
   * How the run ended, as getConversationRun answers: succeeded, or failed (its server went: "failed:
   * ... its server ended it on the way down"). Not interrupted, which is a run that stopped to ask a
   * person and waits on them.
   */
  const ran = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/${CONVERSATION}/runs/([^/]+)$`),
  );
  if (ran)
    return json({
      run: {
        id: decodeURIComponent(ran[1] ?? ""),
        outcome: scene.finished ? "succeeded" : scene.stopped ? "failed" : null,
        endedAt: scene.endedAt ? new Date(scene.endedAt).toISOString() : null,
      },
    });
  // The thread as stored: the person's message, and the reply as the store has it so far.
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({
      messages: scene.runId
        ? [
            ...scene.messages,
            { id: ANSWER, role: "assistant", content: stored(scene) },
          ]
        : [],
    });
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

type Frame = [string | null, string | null, string, string, unknown];

const browsers = new Map<string, Browser>();
/** The fixture as bundled, and the app's font files: built once, read by every test's server. */
let script: string;
let inter: string;

/**
 * The page's sockets, watched from inside the page as the soak watches them: its own `WebSocket`,
 * made a subclass of itself before any of the page's code runs. `drop` closes every open socket to
 * the gateway, as a phone's network going does; `block` makes every one the page opens fail to
 * connect, as with no network, while the page's requests still go through.
 */
function watchSockets() {
  const Native = window.WebSocket;
  const live = new Set<WebSocket>();
  let blocked = false;
  const watched = window as unknown as {
    __sockets: { drop: () => number; block: (on: boolean) => void };
  };
  class Watched extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      const address = new URL(String(url), location.href);
      const ours = address.pathname.endsWith("/websocket");
      const refused = blocked && ours;
      /*
       * A host no resolver knows (`.invalid`), so the socket fails as one with no network does, as
       * the soak does it. WebKit refuses a socket to a blocked port by throwing, which no network
       * never does, and has been seen to leave a refused socket connecting for good: one still
       * connecting a moment later is failed as the browser fails one, an error and a 1006 close.
       */
      super(refused ? "ws://no-network.invalid/" : url, protocols);
      if (refused)
        setTimeout(() => {
          if (this.readyState !== Native.CONNECTING) return;
          this.dispatchEvent(new Event("error"));
          this.dispatchEvent(
            new CloseEvent("close", { code: 1006, wasClean: false }),
          );
        }, 300);
      if (ours) live.add(this);
      this.addEventListener("close", () => live.delete(this));
    }
  }
  window.WebSocket = Watched;
  watched.__sockets = {
    drop: () => {
      let dropped = 0;
      for (const socket of live)
        if (socket.readyState === Native.OPEN) {
          dropped += 1;
          socket.close();
        }
      return dropped;
    },
    block: (on) => {
      blocked = on;
    },
  };
}

/**
 * A test's own stage for one case: a fresh run, and the server and the thread's gateway in one, on
 * this computer, on a port of its own: the page, the API's and the runtime's answers, and Phoenix's
 * JSON protocol on the gateway's socket.
 */
function stage(of: Case): Stage {
  const scene = freshScene(of);
  const server = Bun.serve<{ open: boolean; token: string }>({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request, bun) {
      const url = new URL(request.url);
      if (request.headers.get("upgrade") === "websocket") {
        /*
         * A join token opens one socket, once, as Intelligence's gateway takes it (it consumes the
         * token at the socket's opening): a token spent, or never handed out, is refused.
         */
        const token = url.searchParams.get("join_token") ?? "";
        const held = scene.tokens.get(token);
        if (!held || held.used)
          return new Response("forbidden", { status: 403 });
        held.used = true;
        return bun.upgrade(request, { data: { open: true, token } })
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
        return (
          (await answer(request, staged)) ?? json({ detail: "Not found." }, 404)
        );
      return new Response(
        `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
    },
    websocket: {
      close(socket) {
        socket.data.open = false;
        for (const listener of [...scene.listeners])
          if (listener.socket === socket) scene.listeners.delete(listener);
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
        const params = (payload ?? {}) as Record<string, unknown>;
        scene.joins.push({ at: Date.now(), mode: String(params.stream_mode) });
        const send: Send = (event, body) => {
          if (socket.data.open && socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, topic, event, body]));
        };
        joined(scene, { send, floor: -1, socket }, params);
      },
    },
  });
  const staged: Stage = {
    origin: `http://127.0.0.1:${server.port}`,
    scene,
    stop: () => server.stop(true),
  };
  return staged;
}

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  inter = join(packageDir("@fontsource-variable/inter"), "files");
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
}, BROWSER_TEARDOWN_MS);

/** Styled for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await addStyle(page, await stylesheet([...new Set(classes)]));
}

/** The page told it is hidden, or shown again, as a phone tells it. */
async function visibility(page: Page, state: "hidden" | "visible") {
  await page.evaluate((to) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => to,
    });
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => to === "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

const flat = (words: string) => words.replace(/\s+/g, " ");

/** How much of the reply, from its start, the conversation as drawn reads. */
function replyShown(text: string): number {
  const reply = flat(WHOLE);
  const from = text.indexOf(reply.slice(0, 12));
  if (from === -1) return 0;
  let length = 0;
  while (length < reply.length && text[from + length] === reply[length])
    length += 1;
  return length;
}

/** The conversation as drawn, its whitespace run together. */
async function drawn(page: Page): Promise<string> {
  return flat(await page.locator("main").last().innerText());
}

describe.concurrent.skipIf(!asked)(
  "a reply whose page was away with no network",
  () => {
    endWaitsAfterAll();
    for (const engine of engines)
      for (const one of CASES)
        for (const viewport of WIDTHS)
          test(`${one.stopsAt === null ? "reads whole with no notice" : "says the Bot stopped, with Continue"}, ${one.name}, in ${engine} at ${viewport.width} px`, async () => {
            const staged = stage(one);
            const { origin, scene } = staged;
            const browser = browsers.get(engine);
            if (!browser) throw new Error(`no ${engine}`);
            const page = await browser.newPage({
              viewport,
              reducedMotion: "reduce",
            });
            /*
             * Stopped and closed when the test ends, however it ends: a wait that never ends never
             * reaches the `finally`. The looking stops first, so the page never closes under it.
             */
            let looking = true;
            let look: Promise<void> | undefined;
            atTestEnd(async () => {
              looking = false;
              await look?.catch(() => {});
              await page.close();
              await staged.stop();
            });
            // The reply on screen each time it is looked at: it is never cut back.
            const seen: number[] = [];
            await page.addInitScript(watchSockets);
            page.on("pageerror", (error) => console.error(error));
            try {
              await page.goto(
                `${origin}/channel/${CONVERSATION}?quietMs=${QUIET_MS}`,
              );
              const box = page.getByRole("textbox", { name: "Message" });
              await box.waitFor({ timeout: 15_000 });
              await style(page);
              await box.click();
              await page.keyboard.type(ASKED);
              await page.getByRole("button", { name: "Send message" }).click();

              // The reply streams in, and the person reads its start.
              await page
                .getByText(PIECES.slice(0, 3).join(""), { exact: false })
                .waitFor({ timeout: 15_000 });
              await waitUntil(
                () => scene.written >= BEFORE_DROP,
                "the Bot to write the reply's start",
                { every: 20 },
              );

              const drop = () =>
                page.evaluate(() =>
                  (
                    window as unknown as { __sockets: { drop: () => number } }
                  ).__sockets.drop(),
                );
              const block = (on: boolean) =>
                page.evaluate(
                  (to) =>
                    (
                      window as unknown as {
                        __sockets: { block: (on: boolean) => void };
                      }
                    ).__sockets.block(to),
                  on,
                );
              // They switch away: the page is hidden, its socket dropped and none able to connect. Or,
              // muted, its socket left open with nothing more sent down it.
              await visibility(page, "hidden");
              await block(true);
              expect(one.mute ? mute(scene) : await drop()).toBe(1);
              const droppedAt = Date.now();
              scene.released = true;
              /*
               * Looked at from now on, every tenth of a second: anything said under the turn (a notice
               * that comes and goes is still a false one), how much of the reply reads, and when the
               * reply first reads whole and the turn first reads over.
               */
              let notice = false;
              let wholeAt: number | null = null;
              let stopGoneAt: number | null = null;
              const stop = page.getByRole("button", { name: "Stop the Bot" });
              look = (async () => {
                while (looking) {
                  if ((await page.getByText(RUN_ENDED_UNHEARD).count()) > 0)
                    notice = true;
                  const now = await drawn(page);
                  seen.push(replyShown(now));
                  if (wholeAt === null && now.includes(flat(WHOLE)))
                    wholeAt = Date.now();
                  // When the turn last read as over: a Stop back again is a turn still going.
                  if ((await stop.count()) > 0) stopGoneAt = null;
                  else stopGoneAt ??= Date.now();
                  await sleep(100);
                }
              })();
              await sleep(AWAY_MS);
              // Shown again with the network still gone, and the network back six seconds later.
              await visibility(page, "visible");
              const shownAt = Date.now();
              await sleep(SLOW_NETWORK_MS);
              await block(false);
              const backAt = Date.now();

              // The run ends on the server, and the turn ends on the page.
              await waitUntil(
                () => over(scene),
                "the run to end on the server",
                { every: 100 },
              );
              expect(over(scene)).toBe(true);
              const endedAt = scene.endedAt ?? Date.now();
              // The turn reads as over since the run ended, and the reply or the notice under it.
              await waitUntil(
                () =>
                  stopGoneAt !== null &&
                  stopGoneAt > endedAt &&
                  (notice || wholeAt !== null),
                () =>
                  `the turn to read as over with the whole reply or the notice (Stop gone at ${stopGoneAt}, ended at ${endedAt}, whole at ${wholeAt}, notice ${notice})`,
                { every: 100 },
              );
              looking = false;
              await look;
              const wholeMs = wholeAt === null ? null : wholeAt - endedAt;
              const stopGoneMs =
                stopGoneAt === null ? null : stopGoneAt - endedAt;
              await stop.waitFor({ state: "detached", timeout: 30_000 });
              await style(page);
              await page.evaluate(() => document.fonts.ready);
              await still(page);
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `finished-notice-${one.name.replace(/[^a-z]+/g, "-")}-${engine}-${viewport.width}.png`,
                  ),
                });
              }
              const text = await drawn(page);
              seen.push(replyShown(text));
              console.info(
                JSON.stringify({
                  engine,
                  width: viewport.width,
                  case: one.name,
                  endedAfterShownMs: endedAt - shownAt,
                  endedAfterBackMs: endedAt - backAt,
                  endedAfterDropMs: endedAt - droppedAt,
                  wholeMs,
                  stopGoneMs,
                  shown: `${seen.at(-1)} of ${flat(WHOLE).length}`,
                  notice,
                  joins: scene.joins.map((entry) => ({
                    afterBackMs: entry.at - backAt,
                    mode: entry.mode,
                  })),
                  sinceDropMs: Date.now() - droppedAt,
                }),
              );
              // The run ended where the case says, against the page's way back.
              if (one.name === "run ends after the network is back")
                expect(endedAt).toBeGreaterThan(backAt);
              else expect(endedAt).toBeLessThan(backAt);
              // Before the page could ask about it: a second after its socket went, or on being shown.
              if (one.burst) expect(endedAt - droppedAt).toBeLessThan(1_000);
              // What the reply reads on screen is never cut back to less than it read.
              for (const [at, length] of seen.entries())
                expect(length).toBeGreaterThanOrEqual(seen[at - 1] ?? 0);
              /*
               * A store already holding the whole reply: read back whole, and the turn over, while the
               * page's sockets still can't connect, as before. Nothing waits for the network or reads
               * the reply in twice.
               */
              if (one.store === UP_TO_DATE) {
                expect(wholeAt ?? Number.POSITIVE_INFINITY).toBeLessThan(
                  backAt,
                );
                expect(stopGoneAt ?? Number.POSITIVE_INFINITY).toBeLessThan(
                  backAt,
                );
                // From what was drawn before the socket went straight to the whole reply.
                expect(
                  seen.filter(
                    (length) =>
                      length > (seen[0] ?? 0) && length < flat(WHOLE).length,
                  ),
                ).toEqual([]);
              }
              await expectSettled(() =>
                page.getByText(RUN_UNREACHABLE).count(),
              ).toBe(0);
              expect(
                await page.evaluate(
                  () => document.documentElement.scrollWidth > innerWidth,
                ),
              ).toBe(false);
              if (one.stopsAt === null) {
                // Finished: the reply whole and once, and nothing ever said the Bot stopped.
                expect(notice).toBe(false);
                await expectSettled(() =>
                  page.getByText(RUN_ENDED_UNHEARD).count(),
                ).toBe(0);
                expect(wholeMs).not.toBeNull();
                expect(text.split(flat(WHOLE)).length - 1).toBe(1);
              } else {
                // Stopped part way: it says so, with Continue, under what was written.
                await expectSettled(() =>
                  page.getByText(RUN_ENDED_UNHEARD).count(),
                ).toBe(1);
                await expectSettled(() =>
                  page
                    .getByRole("button", { name: "Continue", exact: true })
                    .count(),
                ).toBe(1);
                expect(text).toContain(
                  flat(PIECES.slice(0, BEFORE_DROP).join("")),
                );
                expect(text).not.toContain(flat(WHOLE));
              }
            } finally {
              await page.close();
              await staged.stop();
            }
          }, 150_000);
  },
);
