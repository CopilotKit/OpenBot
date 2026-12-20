import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { RUN_ENDED_UNHEARD, RUN_UNREACHABLE } from "@/lib/copilot/quiet-run";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A reply whose socket drops part way is joined again at once, with a fresh join token, and reads
 * whole within seconds of the run ending, in a real browser.
 *
 * FOUND BY THE NIGHTLY SOAK against Intelligence staging (1.2.8 candidate). The thread's gateway lets
 * a join token open one socket, once: a socket that drops can't come back on the token it opened
 * with. Two ways seen there:
 *
 * - `socket drop in view` (Chromium): the page in front of the person, its sockets dropped part way
 *   through a long reply. The socket tried again on the token it had already spent, was refused
 *   each time, and the page never joined the thread again: the reply read whole only when the
 *   page's 45-second quiet watch asked about the run, 28 seconds after the run had ended.
 * - `network back after the page is shown` (WebKit): the page hidden, its sockets dropped and none
 *   able to connect, shown again with the network still gone, and the network back a few seconds
 *   later. The socket made three tries while there was no network and none after, and the page
 *   asked about its run once (a wake ask, which doesn't join again) and then waited the whole quiet
 *   period: the reply stalled part way.
 *
 * The real conversation is drawn in the app's frame (run-ended-unheard.fixture.tsx), with the app's
 * runtime client in Intelligence mode. The thread's gateway is a Phoenix socket served here that
 * does what the real one does with a join token: it takes each token once, at the socket's opening,
 * and refuses it after that (403), as Intelligence's `RealtimeGateway.Client.Socket` does. The page's
 * sockets are watched from inside the page, as the soak watches them: dropped by the page's own
 * network going (closed from the page's side), and, with no network, failing to connect.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/rejoin-fresh-token-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, as CI runs it. With
 * OPENBOT_APP_SHOTS=<dir> each ending is saved as rejoin-<way>-<engine>.png.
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
/** How often the Bot writes a piece: the reply takes about fifteen seconds, as a long one does. */
const PIECE_MS = 150;
/** The pieces written before the socket goes. */
const BEFORE_DROP = 10;
/** How long a hidden page is away. */
const AWAY_MS = 2_000;
/** How long the network stays gone after the page is shown again. */
const SLOW_NETWORK_MS = 2_500;
/**
 * The quiet period the page watches with: longer than the test's own timeout, so the quiet watch
 * can never be what catches the run up, only a rejoin of the page's own can. That, not a bound on
 * how many seconds a loaded machine took, is what proves the page joined again by itself
 * (tests/real-clock-bounds.test.ts).
 */
const QUIET_MS = 10 * 60_000;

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
  /** The pieces the Bot has written so far, whoever is listening. */
  written: number;
  finished: boolean;
  finishedAt: number | null;
  /** Channels joined to the run, each with the highest event number already sent to it. */
  listeners: Set<Listener>;
  /** Every join token handed out, by when, and whether a socket has opened with it. */
  tokens: Map<string, Minted>;
  /** Sockets refused for a token already spent, or never handed out. */
  refused: number;
  /**
   * The channel joins the gateway took, each with when, where it came in the server's order
   * (`steps`), and the token its socket opened with.
   */
  joins: { at: number; step: number; token: string; mode: string }[];
  /** The tokens minted and the joins taken so far, counted in the order they came. */
  steps: number;
};
/**
 * A join token handed out: when, where it came in the server's order, which address handed it out
 * (the runtime's run or connect, or the API's join-token operation the page asks about its run
 * with), and whether a socket has opened with it.
 */
type Minted = {
  at: number;
  used: boolean;
  step: number;
  via: "run" | "connect" | "join-tokens";
};
let scene: Scene;
const freshScene = (): Scene => ({
  runId: null,
  messages: [],
  written: 0,
  finished: false,
  finishedAt: null,
  listeners: new Set(),
  tokens: new Map(),
  refused: 0,
  joins: [],
  steps: 0,
});

const ANSWER = "answer";
const STARTED = 0;
const OPENED = 1;
const pieceSeq = (index: number) => 2 + index;
const ENDED = pieceSeq(PIECES.length);
const FINISHED = ENDED + 1;

/** An AG-UI event of the run, numbered as the gateway numbers a run's events. */
function event(seq: number, fields: Record<string, unknown>) {
  const runId = scene.runId ?? "run";
  return {
    ...fields,
    threadId: THREAD,
    runId,
    run_id: runId,
    metadata: { cpki_event_id: `event-${seq}`, cpki_event_seq: seq },
  };
}
const piece = (index: number) =>
  event(pieceSeq(index), {
    type: "TEXT_MESSAGE_CONTENT",
    messageId: ANSWER,
    delta: PIECES[index],
  });

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Send a listener every event of the run past what it has had, in order. */
function catchUp(listener: Listener) {
  if (listener.floor < STARTED)
    listener.send("ag_ui_event", event(STARTED, { type: "RUN_STARTED" }));
  if (listener.floor < OPENED)
    listener.send(
      "ag_ui_event",
      event(OPENED, {
        type: "TEXT_MESSAGE_START",
        messageId: ANSWER,
        role: "assistant",
      }),
    );
  for (let index = 0; index < scene.written; index += 1)
    if (pieceSeq(index) > listener.floor)
      listener.send("ag_ui_event", piece(index));
  listener.floor = Math.max(listener.floor, pieceSeq(scene.written - 1));
  if (scene.finished) {
    if (listener.floor < ENDED)
      listener.send(
        "ag_ui_event",
        event(ENDED, { type: "TEXT_MESSAGE_END", messageId: ANSWER }),
      );
    if (listener.floor < FINISHED)
      listener.send("ag_ui_event", event(FINISHED, { type: "RUN_FINISHED" }));
    listener.floor = FINISHED;
  }
}

/** The Bot writing its reply, piece by piece, to every channel joined to the run. */
async function write() {
  while (scene.written < PIECES.length) {
    const index = scene.written;
    scene.written += 1;
    for (const listener of scene.listeners)
      if (pieceSeq(index) > listener.floor) {
        listener.floor = pieceSeq(index);
        listener.send("ag_ui_event", piece(index));
      }
    await sleep(PIECE_MS);
  }
  scene.finished = true;
  scene.finishedAt = Date.now();
  for (const listener of scene.listeners) {
    catchUp(listener);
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
function joined(listener: Listener, params: Record<string, unknown>) {
  const mode = params.stream_mode === "run" ? "run" : "connect";
  if (!scene.runId) {
    listener.send("replay_complete", { latestEventId: null });
    listener.send("stream_idle", { latestEventId: null });
    return;
  }
  listener.floor = mode === "run" ? -1 : seenUpTo(params.last_seen_event_id);
  catchUp(listener);
  if (mode === "connect")
    listener.send("replay_complete", {
      latestEventId: `event-${Math.max(listener.floor, 0)}`,
    });
  if (scene.finished) {
    listener.send("stream_idle", { latestEventId: `event-${FINISHED}` });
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
/** A fresh join token, as the runtime hands one out on every run, connect and join-token ask. */
const credentials = (via: Minted["via"]) => {
  minted += 1;
  const joinToken = `join-token-${minted}`;
  scene.steps += 1;
  scene.tokens.set(joinToken, {
    at: Date.now(),
    used: false,
    step: scene.steps,
    via,
  });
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
  // Joining the thread: nothing to join before the first run.
  if (path.endsWith("/connect")) {
    if (!scene.runId) return new Response(null, { status: 204 });
    return json(credentials("connect"));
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
    setTimeout(() => void write(), 300);
    return json(credentials("run"));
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
  // Whether the conversation has a run going: the run, until the Bot has written its last piece.
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`)
    return json(
      {
        ...credentials("join-tokens"),
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        runId: scene.finished ? null : scene.runId,
      },
      201,
    );
  // How the run ended, as getConversationRun answers.
  const ran = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/${CONVERSATION}/runs/([^/]+)$`),
  );
  if (ran)
    return json({
      run: {
        id: decodeURIComponent(ran[1] ?? ""),
        outcome: scene.finished ? "succeeded" : null,
        endedAt: scene.finished ? new Date().toISOString() : null,
      },
    });
  // The thread as stored: the person's message, and the reply as far as written, in order.
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({
      messages: scene.runId
        ? [
            ...scene.messages,
            {
              id: ANSWER,
              role: "assistant",
              content: PIECES.slice(0, scene.written).join(""),
            },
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
let server: ReturnType<typeof Bun.serve> | undefined;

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
      // Nothing listens on port 9: the socket fails as one with no network does.
      super(blocked && ours ? "ws://127.0.0.1:9/blocked" : url, protocols);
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

beforeAll(async () => {
  if (!asked) return;
  const script = await bundle();
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  /*
   * The server and the thread's gateway in one, on this computer: the page, the API's and the
   * runtime's answers, and Phoenix's JSON protocol on the gateway's socket.
   */
  server = Bun.serve<{ open: boolean; token: string }>({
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
        if (!held || held.used) {
          scene.refused += 1;
          return new Response("forbidden", { status: 403 });
        }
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
        return (await answer(request)) ?? json({ detail: "Not found." }, 404);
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
        scene.steps += 1;
        scene.joins.push({
          at: Date.now(),
          step: scene.steps,
          token: socket.data.token,
          mode: String(params.stream_mode),
        });
        const send: Send = (event, body) => {
          if (socket.data.open && socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, topic, event, body]));
        };
        joined({ send, floor: -1, socket }, params);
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

/** Styled for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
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

/** The conversation as drawn, its whitespace run together. */
async function drawn(page: Page): Promise<string> {
  return flat(await page.locator("main").last().innerText());
}

const WAYS = [
  "socket drop in view",
  "network back after the page is shown",
] as const;

describe.skipIf(!asked)("a reply whose socket drops part way", () => {
  for (const engine of engines)
    for (const way of WAYS)
      test(`is joined again at once with a fresh token and reads whole, ${way}, in ${engine}`, async () => {
        scene = freshScene();
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        // A phone's window.
        const page = await browser.newPage({
          viewport: { width: 390, height: 844 },
          reducedMotion: "reduce",
        });
        // Closed once the test ends, however it ends: a wait that never comes true never reaches
        // the `finally` below. A page already closed closes again quietly.
        atTestEnd(() => page.close());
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
            "the reply's start written",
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
          // What the server did from here on, it did after the socket went.
          const stepAtDrop = scene.steps;
          // When a socket could connect again.
          let back: number;
          if (way === "socket drop in view") {
            // In view all along: a call's overlay takes the focus and gives it back, and the
            // socket drops on the mobile network while the Bot writes on.
            await page.evaluate(() => window.dispatchEvent(new Event("blur")));
            back = Date.now();
            expect(await drop()).toBe(1);
            await sleep(1_000);
            await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          } else {
            // They switch away: the page is hidden, its socket dropped and none able to connect.
            await visibility(page, "hidden");
            await block(true);
            expect(await drop()).toBe(1);
            await sleep(AWAY_MS);
            // Shown again, and the network comes back a moment after.
            await visibility(page, "visible");
            await sleep(SLOW_NETWORK_MS);
            await block(false);
            back = Date.now();
          }
          expect(scene.finished).toBe(false);

          // Joined again soon: the gateway takes a socket only on a token not yet spent. These waits
          // have no deadline of their own; the test's limit ends one that never comes true.
          const rejoin = await waitUntil(
            () => scene.joins.find((one) => one.at >= back),
            "a join once a socket could connect again",
          );
          const rejoinMs = rejoin.at - back;

          // The turn ends, and the whole reply reads on screen soon after.
          await waitUntil(() => scene.finished, "the turn to end", {
            every: 100,
          });
          expect(scene.finished).toBe(true);
          const since = scene.finishedAt ?? Date.now();
          await waitUntil(
            async () => (await drawn(page)).includes(flat(WHOLE)),
            "the whole reply drawn",
            { every: 100 },
          );
          const wholeMs = Date.now() - since;
          await page
            .getByRole("button", { name: "Stop the Bot" })
            .waitFor({ state: "detached", timeout: 30_000 });
          await style(page);
          await page.evaluate(() => document.fonts.ready);
          await still(page);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(
                shots,
                `rejoin-${way.replace(/[^a-z]+/g, "-")}-${engine}.png`,
              ),
            });
          }
          const text = await drawn(page);
          console.info(
            JSON.stringify({
              engine,
              way,
              rejoinMs,
              wholeMs,
              refused: scene.refused,
              stepAtDrop,
              tokens: [...scene.tokens].map(([token, one]) => ({
                token,
                step: one.step,
                via: one.via,
              })),
              joins: scene.joins.map((one) => ({
                at: one.at - back,
                step: one.step,
                token: one.token,
                mode: one.mode,
              })),
            }),
          );
          // Joined again once a socket could connect, on a token the runtime minted after the
          // socket went...
          expect(rejoin).toBeDefined();
          const fresh = scene.tokens.get(rejoin.token);
          expect(fresh?.via).toBe("connect");
          expect(fresh?.step ?? 0).toBeGreaterThan(stepAtDrop);
          // ...of the page's own doing: it asked the API about its run after the socket went, and
          // joined again on that answer, where CopilotKit's agent asks the runtime for a token
          // only after refusals of its own and never asks the API.
          expect(
            [...scene.tokens.values()].some(
              (one) =>
                one.via === "join-tokens" &&
                one.step > stepAtDrop &&
                one.step < (fresh?.step ?? 0),
            ),
          ).toBe(true);
          // And the reply read whole, which with the quiet watch out of reach only that rejoin can do.
          expect(wholeMs).not.toBeNull();
          // The reply, whole and once, with no notice under it.
          expect(text.split(flat(WHOLE)).length - 1).toBe(1);
          await expectSettled(() =>
            page.getByText(RUN_ENDED_UNHEARD).count(),
          ).toBe(0);
          await expectSettled(() =>
            page.getByText(RUN_UNREACHABLE).count(),
          ).toBe(0);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth > innerWidth,
            ),
          ).toBe(false);
        } finally {
          await page.close();
        }
      }, 120_000);
});
