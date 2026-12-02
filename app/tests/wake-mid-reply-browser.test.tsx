import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { RUN_ENDED_UNHEARD, RUN_UNREACHABLE } from "@/lib/copilot/quiet-run";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { still } from "./page-still";

/**
 * A reply that was streaming while the page was hidden reads whole and in order once the page is
 * shown again, in a real browser.
 *
 * Found on OpenBot Cloud (1.2.7), in Safari on an iPhone with a call going on: a person asked "Kira
 * vs quick" and switched away while the reply streamed. Back on the page, the reply read as pieces
 * of the right words, out of order and with gaps ("** helps build AWS'sInventaws/6ki 's briefiro
 * session the us, Quick be with I own ** can app its"), and stayed that way.
 *
 * Why: a phone drops a hidden page's socket while the run goes on. Shown again, the page catches the
 * run up by joining the thread once more, either by its socket coming back or, when nothing of the
 * run has reached it a moment after it was shown, by a join of its own (`SILENT_AFTER_ASKS`, which
 * #2591 made a wake reach in five seconds). The gateway answers a join while a run is going with
 * what it has stored of the reply so far: some of the pieces, stored out of order, in one block, and
 * every later piece numbered below the highest one in it dropped as already sent. That block is
 * added onto the reply already on screen, and nothing put it right once the run was over.
 *
 * The real conversation is drawn in the app's frame (run-ended-unheard.fixture.tsx), with the app's
 * runtime client in Intelligence mode. The thread's gateway is a Phoenix socket served here, sending
 * what the real one sends: the run's events live, and on a join while the run goes on, the block.
 * The person types and sends with a real keyboard and a real click; the page is hidden mid-reply
 * (the browser told it is hidden, and its socket dropped and refused, as a phone's is) and shown
 * again. Two ways back, both seen on phones:
 *
 * - the network comes back slowly, so the page's own join after the wake catches the run up;
 * - the socket comes back at once, and its own rejoin catches the run up.
 *
 * Each way, once the turn is over, the reply reads exactly as stored, once, with no notice.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/wake-mid-reply-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each ending is saved as wake-mid-reply-<way>-<engine>-<theme>.png.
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

const ASKED = "Kira vs quick";
/** The reply as the thread stores it: one paragraph, so it reads back as one line of text. */
const WHOLE =
  "Kiro helps a team build an application, and Quick is where employees go to work with agents. " +
  "Both were shown at AWS re:Invent this week. Kiro is more complementary to CopilotKit: it builds " +
  "the app, and CopilotKit puts an agent inside it so its users can see, edit or approve what the " +
  "agent does. Quick is the direct OpenBot competitor, so I would focus OpenBot on buyers who need " +
  "their own agents inside their own cloud, with their own approval rules.";
/** The reply in the pieces the Bot streamed it in, about nine characters each, in order. */
const PIECES = (() => {
  const pieces: string[] = [];
  for (let at = 0; at < WHOLE.length; at += 9)
    pieces.push(WHOLE.slice(at, at + 9));
  return pieces;
})();
/** How often the Bot writes a piece: the reply takes about ten seconds, as a long one does. */
const PIECE_MS = 200;
/** The pieces written before the page is hidden. */
const BEFORE_HIDDEN = 12;
/** How long the page stays hidden. */
const HIDDEN_MS = 2_500;
/** How long a page shown again waits before it asks about its run, as #2591 has it, shortened. */
const WAKE_MS = 1_500;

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

/** The run on the server, and the gateway's view of it. */
type Scene = {
  runId: string | null;
  messages: unknown[];
  /** The pieces the Bot has written so far, whoever is listening. */
  written: number;
  finished: boolean;
  /** Whether the gateway takes sockets: not while the phone is off the network. */
  accepting: boolean;
  /** Channels joined to the run, each with the highest event number already sent to it. */
  listeners: Set<{ send: Send; floor: number }>;
  /** The joins asked for at the runtime (`/connect`) and at the gateway, by stream mode. */
  restJoins: number;
  socketJoins: { run: number; connect: number };
};
let scene: Scene;
const freshScene = (): Scene => ({
  runId: null,
  messages: [],
  written: 0,
  finished: false,
  accepting: true,
  listeners: new Set(),
  restJoins: 0,
  socketJoins: { run: 0, connect: 0 },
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

/**
 * The pieces the gateway had stored of the first `written` when a join asks: a batch's pieces are
 * stored out of order, so the ones stored first are scattered through it.
 */
const storedOnJoin = (written: number) =>
  Array.from({ length: written }, (_, index) => index).filter(
    (index) => index % 3 !== 1 || index === written - 1,
  );

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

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
  for (const listener of scene.listeners) {
    listener.send(
      "ag_ui_event",
      event(ENDED, { type: "TEXT_MESSAGE_END", messageId: ANSWER }),
    );
    listener.send("ag_ui_event", event(FINISHED, { type: "RUN_FINISHED" }));
    listener.send("stream_idle", { latestEventId: `event-${FINISHED}` });
  }
}

/** What the gateway sends a channel joined to the thread. */
function joined(send: Send, params: Record<string, unknown>) {
  const mode = params.stream_mode === "run" ? "run" : "connect";
  scene.socketJoins[mode] += 1;
  if (!scene.runId) {
    send("replay_complete", { latestEventId: null });
    send("stream_idle", { latestEventId: null });
    return;
  }
  // The run over: the whole of it, replayed.
  if (scene.finished) {
    for (const one of [
      event(STARTED, { type: "RUN_STARTED" }),
      event(OPENED, {
        type: "TEXT_MESSAGE_START",
        messageId: ANSWER,
        role: "assistant",
      }),
      { ...piece(0), delta: WHOLE },
      event(ENDED, { type: "TEXT_MESSAGE_END", messageId: ANSWER }),
      event(FINISHED, { type: "RUN_FINISHED" }),
    ])
      send("ag_ui_event", one);
    send("replay_complete", { latestEventId: `event-${FINISHED}` });
    send("stream_idle", { latestEventId: `event-${FINISHED}` });
    return;
  }
  send("ag_ui_event", event(STARTED, { type: "RUN_STARTED" }));
  send(
    "ag_ui_event",
    event(OPENED, {
      type: "TEXT_MESSAGE_START",
      messageId: ANSWER,
      role: "assistant",
    }),
  );
  const listener = { send, floor: OPENED };
  if (mode === "run" || scene.written === 0) {
    // The run's own stream, from its start: each piece live.
    scene.listeners.add(listener);
    if (mode === "connect")
      send("replay_complete", { latestEventId: `event-${OPENED}` });
    return;
  }
  // Joined while the run goes on: the block of what was stored so far, its highest number last.
  const stored = storedOnJoin(scene.written);
  const highest = stored[stored.length - 1] ?? 0;
  send("ag_ui_event", {
    ...piece(highest),
    delta: stored.map((index) => PIECES[index]).join(""),
  });
  send("replay_complete", { latestEventId: `event-${pieceSeq(highest)}` });
  listener.floor = pieceSeq(highest);
  scene.listeners.add(listener);
}

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

let origin = "";
const credentials = () => ({
  threadId: THREAD,
  runId: scene.runId,
  joinToken: "join-token",
  realtime: {
    clientUrl: `${origin.replace("http", "ws")}/client`,
    topic: `thread:${THREAD}`,
  },
});

/** What the server answers at the API's and the runtime's addresses. */
async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (process.env.WAKE_TEST_TRACE)
    console.info(`${Date.now() % 100_000} ${request.method} ${path}`);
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
    scene.restJoins += 1;
    return json(credentials());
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
      openbotVersion: "v1.2.7",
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
        ...credentials(),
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
/** The sockets open now, to drop them as a phone does when its page is hidden. */
const sockets = new Set<{ terminate: () => void }>();
/** Every socket dropped as a network drops it: no closing handshake, so the browser reconnects. */
const dropSockets = () => {
  for (const socket of [...sockets]) socket.terminate();
};

beforeAll(async () => {
  if (!asked) return;
  const script = await bundle();
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  /*
   * The server and the thread's gateway in one, on this computer: the page, the API's and the
   * runtime's answers, and Phoenix's JSON protocol on the gateway's socket.
   */
  server = Bun.serve<{ open: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request, bun) {
      const url = new URL(request.url);
      if (request.headers.get("upgrade") === "websocket") {
        if (process.env.WAKE_TEST_TRACE)
          console.info(
            `${Date.now() % 100_000} socket ${scene.accepting ? "taken" : "refused"}`,
          );
        // Off the network: the socket cannot connect.
        if (!scene.accepting)
          return new Response("unavailable", { status: 503 });
        return bun.upgrade(request, { data: { open: true } })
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
        return (await answer(request)) ?? json({ detail: "Not found." }, 404);
      const theme = url.searchParams.get("theme") ?? "light";
      return new Response(
        `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
    },
    websocket: {
      open(socket) {
        sockets.add(socket);
      },
      close(socket) {
        socket.data.open = false;
        sockets.delete(socket);
        for (const listener of [...scene.listeners])
          if ((listener as { socket?: unknown }).socket === socket)
            scene.listeners.delete(listener);
      },
      message(socket, message) {
        const [joinRef, ref, topic, name, payload] = JSON.parse(
          String(message),
        ) as Frame;
        if (process.env.WAKE_TEST_TRACE && name !== "phx_join")
          console.info(`${Date.now() % 100_000} frame ${topic} ${name}`);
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
        if (process.env.WAKE_TEST_TRACE)
          console.info(
            `${Date.now() % 100_000} join ${JSON.stringify(payload)} written=${scene.written}`,
          );
        const send: Send = (event, body) => {
          if (socket.data.open && socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, topic, event, body]));
        };
        const before = new Set(scene.listeners);
        joined(send, (payload ?? {}) as Record<string, unknown>);
        // Each listener this join added goes when its socket does.
        for (const listener of scene.listeners)
          if (!before.has(listener))
            (listener as { socket?: unknown }).socket = socket;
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
});

/** Styled for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

async function shoot(page: Page, name: string) {
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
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
    if (to === "hidden")
      window.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: true }),
      );
    else
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      );
  }, state);
}

/** The Bot's reply as drawn, its whitespace run together. */
async function drawn(page: Page): Promise<string> {
  return (await page.locator("main").last().innerText()).replace(/\s+/g, " ");
}

const flat = (words: string) => words.replace(/\s+/g, " ");

/**
 * The ways a reply's stream is caught up part way, each seen on a phone:
 *
 * - `socket drop in view`: the page stays in front of the person (a call's overlay blurs and
 *   focuses it), and its socket drops on a mobile network and comes back on its own;
 * - `hidden, socket back at once`: the page is hidden and shown again, and its socket comes back;
 * - `hidden, slow network`: shown again, the network is slow to come back, so the page's own join,
 *   a moment after it was shown, catches the run up.
 */
const WAYS = [
  "socket drop in view",
  "hidden, socket back at once",
  "hidden, slow network",
] as const;

describe.skipIf(!asked)("a reply whose stream is caught up part way", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const way of WAYS)
        test(`reads whole and in order once the turn is over, ${way}, in ${engine}, ${theme}`, async () => {
          scene = freshScene();
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          // A phone's window.
          const page = await browser.newPage({
            viewport: { width: 390, height: 844 },
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          page.on("pageerror", (error) => console.error(error));
          try {
            await page.goto(
              `${origin}/channel/${CONVERSATION}?quietMs=20000&wakeMs=${WAKE_MS}&theme=${theme}`,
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
            while (scene.written < BEFORE_HIDDEN) await sleep(20);

            scene.accepting = false;
            if (way === "socket drop in view") {
              // In view all along: a call's overlay takes the focus and gives it back, and the
              // socket drops on the mobile network while the Bot writes on.
              await page.evaluate(() =>
                window.dispatchEvent(new Event("blur")),
              );
              dropSockets();
              await sleep(1_000);
              await page.evaluate(() =>
                window.dispatchEvent(new Event("focus")),
              );
            } else {
              // They switch away: the page is hidden and its socket dropped, while the Bot writes on.
              await visibility(page, "hidden");
              dropSockets();
              await sleep(HIDDEN_MS);
              // Shown again, with the Bot still writing.
              expect(scene.finished).toBe(false);
              await visibility(page, "visible");
              // The network comes back only after the page has asked about its run.
              if (way === "hidden, slow network") await sleep(WAKE_MS + 1_000);
            }
            expect(scene.finished).toBe(false);
            scene.accepting = true;

            // The turn ends.
            const until = Date.now() + 30_000;
            while (!scene.finished && Date.now() < until) await sleep(100);
            expect(scene.finished).toBe(true);
            await page
              .getByRole("button", { name: "Stop the Bot" })
              .waitFor({ state: "detached", timeout: 30_000 });
            // A read back from the thread is given its moment.
            await sleep(4_000);
            await shoot(
              page,
              `wake-mid-reply-${way.replace(/[^a-z]+/g, "-")}-${engine}-${theme}`,
            );
            const text = await drawn(page);
            console.info(
              JSON.stringify({
                engine,
                theme,
                way,
                restJoins: scene.restJoins,
                socketJoins: scene.socketJoins,
              }),
            );
            // The reply, whole and once: no piece out of place, none twice, none missing.
            expect(text).toContain(flat(WHOLE));
            expect(text.split(flat(WHOLE)).length - 1).toBe(1);
            expect(text.split(PIECES[0] ?? "").length - 1).toBe(1);
            expect(await page.getByText(RUN_ENDED_UNHEARD).count()).toBe(0);
            expect(await page.getByText(RUN_UNREACHABLE).count()).toBe(0);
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
