import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ServerWebSocket } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { RUN_ENDED_UNHEARD } from "@/lib/copilot/quiet-run";
import { RECONNECTING_LINE } from "@/lib/copilot/reconnecting";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * THE PAGE'S RUN STATE FOLLOWS THE SERVER'S, WHEN A RUN'S EVENTS STALL OR COME LATE.
 *
 * FOUND ON CANDIDATE 4, 12 DEC 2026, while the service that carries a run's events stalled for five
 * minutes (13:54 to 13:59 PT) and the server failed the runs it could not deliver ("Timed out trying
 * to durably deliver runner events"). The page fell out of step with the run four ways:
 * - it stayed on "Thinking", with nothing said, while nothing of the run reached it;
 * - it said "The Bot stopped before it finished" with Stop still up;
 * - a message typed meanwhile sat "Queued", though the server had answered it 409 "The Bot isn't
 *   working on anything here";
 * - and the notice it had said was gone after a reload.
 *
 * Here: the real conversation in the app's frame (run-ended-unheard.fixture.tsx) with the app's
 * runtime client, against a server on this machine that answers as the runtime and the thread's
 * gateway do, and whose gateway can stall: it keeps a run's events and sends none of them, as the
 * stalled service did. Every check reads the page by role, name and state, and a watch in the page
 * fails the test if Stop and a turn's "stopped" notice are ever drawn together.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/run-state-follows-server-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as run-state-<case>-<step>-<engine>-<width>.png.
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

const ASKED = "Read the five call transcripts and post a summary of each.";
const WORKING = "I'm checking the remaining transcripts now";
const REST = " and have posted the last summary.";
const FOLLOW = "Skip the internal calls.";
const ANSWERED = "Done. The internal calls are left out.";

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
type Frame = [string | null, string | null, string, string, unknown];

/** One run on the thread: its events so far, and how the server keeps its end. */
type Run = {
  id: string;
  events: unknown[];
  outcome: "succeeded" | "failed" | null;
};

type Scene = {
  /** Every run the runtime took, by the person's last words in it. */
  runs: { runId: string; last: unknown }[];
  current: Run | null;
  listeners: Set<Send>;
  /** The run going on the server, as a join token names it. */
  going: string | null;
  /** The gateway is stalled: it keeps the run's events and sends none, replay included. */
  stalled: boolean;
  /** How the first run ends on the server: failed, its last events never delivered, or not at all. */
  firstRunFails: boolean;
  /** Messages handed to the Bot mid-turn, and what the server answered each. */
  midTurn: number[];
  stored: unknown[];
  tokens: Set<string>;
  /** The sockets open now, and whether the gateway refuses new ones (a dropped stream). */
  sockets: Set<ServerWebSocket<{ open: boolean }>>;
  refuseSockets: boolean;
};
let scene: Scene;
const freshScene = (firstRunFails: boolean): Scene => ({
  runs: [],
  current: null,
  listeners: new Set(),
  going: null,
  stalled: false,
  firstRunFails,
  midTurn: [],
  stored: [],
  tokens: new Set(),
  sockets: new Set(),
  refuseSockets: false,
});

let origin = "";
let minted = 0;
let seq = 0;

const credentials = () => {
  minted += 1;
  const joinToken = `join-token-${minted}`;
  scene.tokens.add(joinToken);
  return {
    threadId: THREAD,
    runId: scene.going,
    joinToken,
    realtime: {
      clientUrl: `${origin.replace("http", "ws")}/client`,
      topic: `thread:${THREAD}`,
    },
  };
};

/** Put an event on the run, numbered as the gateway numbers them; sent unless the gateway stalls. */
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
  if (scene.current === run && !scene.stalled)
    for (const send of scene.listeners) send("ag_ui_event", event);
}

function idle() {
  for (const send of scene.listeners)
    send("stream_idle", { latestEventId: `event-${seq}` });
  scene.listeners.clear();
}

/**
 * A run asked for. The person's first one says a line and then its events stall; on the server it
 * either goes on (`firstRunFails` false) or fails a moment later with its end never delivered. The
 * next one answers at once, the gateway back.
 */
function start(input: {
  runId: string;
  messages: { id: string; role: string; content?: unknown }[];
}) {
  const person = input.messages.filter((message) => message.role === "user");
  const last = person.at(-1)?.content;
  scene.runs.push({ runId: input.runId, last });
  const run: Run = { id: input.runId, events: [], outcome: null };
  scene.current = run;
  scene.going = run.id;
  if (last === ASKED) {
    scene.stored = [
      ...person,
      { id: "working", role: "assistant", content: WORKING },
    ];
    setTimeout(() => {
      emit(run, { type: "RUN_STARTED" });
      emit(run, {
        type: "TEXT_MESSAGE_START",
        messageId: "working",
        role: "assistant",
      });
      emit(run, {
        type: "TEXT_MESSAGE_CONTENT",
        messageId: "working",
        delta: WORKING,
      });
      scene.stalled = true;
      if (scene.firstRunFails)
        setTimeout(() => {
          // The runner could not deliver its events: the run fails on the server, unheard.
          run.outcome = "failed";
          scene.going = null;
        }, 500);
    }, 150);
    return;
  }
  scene.stalled = false;
  const messageId = `reply-${run.id}`;
  scene.stored = [
    ...scene.stored,
    ...person.slice(-1),
    { id: messageId, role: "assistant", content: ANSWERED },
  ];
  setTimeout(() => {
    emit(run, { type: "RUN_STARTED" });
    emit(run, { type: "TEXT_MESSAGE_START", messageId, role: "assistant" });
    emit(run, { type: "TEXT_MESSAGE_CONTENT", messageId, delta: ANSWERED });
    emit(run, { type: "TEXT_MESSAGE_END", messageId });
    emit(run, { type: "RUN_FINISHED" });
    run.outcome = "succeeded";
    scene.going = null;
    idle();
  }, 150);
}

/** The gateway comes back and the first run, still going, says the rest and finishes. */
function unstall() {
  const run = scene.current;
  scene.stalled = false;
  if (!run || run.outcome !== null) return;
  emit(run, {
    type: "TEXT_MESSAGE_CONTENT",
    messageId: "working",
    delta: REST,
  });
  emit(run, { type: "TEXT_MESSAGE_END", messageId: "working" });
  emit(run, { type: "RUN_FINISHED" });
  run.outcome = "succeeded";
  scene.going = null;
  scene.stored = [
    ...scene.stored.slice(0, -1),
    { id: "working", role: "assistant", content: `${WORKING}${REST}` },
  ];
  idle();
}

function joined(send: Send, params: Record<string, unknown>) {
  const run = scene.current;
  const mode = params.stream_mode === "run" ? "run" : "connect";
  // A stalled gateway takes the join and sends nothing: no replay, no end.
  if (scene.stalled) {
    scene.listeners.add(send);
    return;
  }
  if (!run) {
    send("replay_complete", { latestEventId: null });
    send("stream_idle", { latestEventId: null });
    return;
  }
  for (const event of run.events) send("ag_ui_event", event);
  if (mode === "connect")
    send("replay_complete", { latestEventId: `event-${seq}` });
  // A run the server has ended, delivered or not, ends the join.
  if (run.outcome !== null) {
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

/** The last run as a join token says it (`lastRun`). */
const lastRun = () => {
  const run = scene.current;
  if (!run) return null;
  return {
    id: run.id,
    outcome: run.outcome,
    endedAt: run.outcome === null ? null : new Date().toISOString(),
  };
};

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
    if (!scene.current) return new Response(null, { status: 204 });
    return json(credentials());
  }
  if (path.endsWith("/run")) {
    start(await request.json());
    return json(credentials());
  }
  if (/\/agent\/[^/]+\/stop\//.test(path))
    return json({ stopped: false, message: "No active run." });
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
      openbotVersion: "v1.2.18",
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
      // Messages typed while the Bot works are handed to it for its next step.
      midTurnMessages: true,
    });
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/refused-turns$/.test(path))
    return json({ refusedTurns: [], nextCursor: null });
  if (
    path === `${ORGANIZATION}/conversations/${CONVERSATION}/mid-turn-messages`
  ) {
    // What the server answers while no run of the person's is going (`ConversationNotWorking`).
    if (scene.going === null) {
      scene.midTurn.push(409);
      return Response.json(
        {
          type: "https://open.bot/errors/conversation-not-working",
          title: "The Bot isn't working on anything.",
          status: 409,
          detail:
            "The Bot isn't working on anything here. Send it as a message.",
          code: "CONVERSATION_NOT_WORKING",
          category: "conflict",
          retryable: false,
        },
        {
          status: 409,
          headers: { "content-type": "application/problem+json" },
        },
      );
    }
    const body = (await request.json()) as { id: string; text: string };
    scene.midTurn.push(202);
    return json(
      { message: { id: body.id, state: "waiting", text: body.text } },
      202,
    );
  }
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`)
    return json(
      {
        ...credentials(),
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        runId: scene.going,
        lastRun: lastRun(),
      },
      201,
    );
  const ran = path.match(
    new RegExp(`^${ORGANIZATION}/conversations/${CONVERSATION}/runs/([^/]+)$`),
  );
  if (ran) {
    const id = decodeURIComponent(ran[1] ?? "");
    const run = scene.current?.id === id ? scene.current : null;
    return json({
      run: {
        id,
        outcome: run?.outcome ?? "succeeded",
        endedAt: run?.outcome === null ? null : new Date().toISOString(),
      },
    });
  }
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
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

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
        if (scene.refuseSockets || !scene.tokens.delete(token))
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
      return new Response(
        `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
    },
    websocket: {
      open(socket) {
        scene.sockets.add(socket);
      },
      close(socket) {
        socket.data.open = false;
        scene.sockets.delete(socket);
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
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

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
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/**
 * Watches the page, every frame, for Stop or the live line drawn beside a turn's "stopped" notice,
 * and counts each time it sees them together. Read with `togetherSeen`.
 */
async function watchStopAndNotice(page: Page) {
  await page.evaluate(() => {
    const global = window as unknown as { togetherSeen: number };
    global.togetherSeen = 0;
    const look = () => {
      // Stop, or the live line that says the Bot is still on it ("Thinking", "Reconnecting…").
      const stop = document.querySelector(
        '[aria-label="Stop the Bot"], .tool-line-running',
      );
      const notice = document.querySelector(
        '[data-testid="transcript-stopped"]',
      );
      if (stop && notice) global.togetherSeen += 1;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
}

/** Counts, every frame from now, the frames in which `words` are on the page. Returns how to read it. */
async function watchSaid(page: Page, words: string) {
  await page.evaluate((said) => {
    const global = window as unknown as { saidFrames: number };
    global.saidFrames = 0;
    const look = () => {
      if (document.body.innerText.includes(said)) global.saidFrames += 1;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, words);
  return () =>
    page.evaluate(
      () => (window as unknown as { saidFrames: number }).saidFrames,
    );
}

const togetherSeen = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { togetherSeen: number }).togetherSeen,
  );

async function open(page: Page, quietMs: number) {
  await page.goto(`${origin}/channel/${CONVERSATION}?quietMs=${quietMs}`);
  await watchStopAndNotice(page);
}

async function ask(page: Page) {
  const box = page.getByRole("textbox", { name: "Message" });
  await box.click();
  await box.fill(ASKED);
  await page.getByRole("button", { name: "Send message" }).click();
  await page.getByText(WORKING).first().waitFor({ timeout: 15_000 });
}

const windows = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

describe.skipIf(!asked)(
  "the page's run state follows the server's when a run's events stall",
  () => {
    for (const engine of engines)
      for (const window of windows) {
        const page = async () => {
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const made = await browser.newPage({
            viewport: window,
            reducedMotion: "reduce",
          });
          atTestEnd(() => made.close());
          made.on("pageerror", (error) => console.error(error));
          return made;
        };
        const shot = (name: string) =>
          `run-state-${name}-${engine}-${window.width}`;

        test(`a message the server says no run is waiting for ends the stale turn and goes, in ${engine}, ${window.width}px`, async () => {
          scene = freshScene(true);
          const tab = await page();
          // Longer than the test: only the server's 409 can end the turn in time.
          await open(tab, 120_000);
          await ask(tab);
          await waitUntil(
            () => scene.going === null,
            "the run failed on the server",
          );
          const box = tab.getByRole("textbox", { name: "Message" });
          await box.click();
          await box.fill(FOLLOW);
          await tab.getByRole("button", { name: "Queue message" }).click();
          await shoot(tab, shot("409-1-queued"));

          // The server's 409 is its answer: the turn ends and the message goes, once.
          await waitUntil(
            () => scene.midTurn.includes(409),
            "the server said no run is going",
          );
          await tab.getByText(ANSWERED).waitFor({ timeout: 15_000 });
          await tab
            .getByRole("button", { name: `Remove queued message: ${FOLLOW}` })
            .waitFor({ state: "detached" });
          await tab
            .getByRole("button", { name: "Stop the Bot" })
            .waitFor({ state: "detached" });
          await shoot(tab, shot("409-2-sent"));
          expect(scene.runs.map((run) => run.last)).toEqual([ASKED, FOLLOW]);
          expect(await togetherSeen(tab)).toBe(0);
        }, 90_000);

        /*
         * A RUN GOING THAT SAYS NOTHING, ON A SOCKET THAT ANSWERS, IS A BOT THINKING. Found on
         * candidate 5 (12 Dec 2026): "Reconnecting…" stood on the turn's line through every model call
         * over the quiet period, and for half a minute after six approvals, with nothing dropped.
         */
        test(`a run going that says nothing on a socket that answers is never said as reconnecting, then streams on, in ${engine}, ${window.width}px`, async () => {
          scene = freshScene(false);
          const tab = await page();
          await open(tab, 2_000);
          await ask(tab);
          // Three quiet periods with the run going: still working, never "Reconnecting…".
          await waitUntil(
            () => scene.going !== null && scene.stalled,
            "the run going quietly",
          );
          const said = await watchSaid(tab, RECONNECTING_LINE);
          await tab.waitForTimeout(6_500);
          // at once: whether the line was ever said in those three quiet periods, counted every frame.
          expect(await said()).toBe(0);
          await expectSettled(() =>
            tab.getByRole("button", { name: "Stop the Bot" }).count(),
          ).toBe(1);
          // at once: the turn is still going, so no stopped notice at this moment.
          expect(await tab.getByTestId("transcript-stopped").count()).toBe(0);
          await shoot(tab, shot("quiet-1-thinking"));

          unstall();
          await tab.getByText(`${WORKING}${REST}`).waitFor({ timeout: 15_000 });
          await tab
            .getByRole("button", { name: "Stop the Bot" })
            .waitFor({ state: "detached" });
          // at once: counted every frame from the first quiet period to the answer.
          expect(await said()).toBe(0);
          expect(await togetherSeen(tab)).toBe(0);
        }, 90_000);

        test(`a run going whose socket drops says it is reconnecting, then streams on, in ${engine}, ${window.width}px`, async () => {
          scene = freshScene(false);
          const tab = await page();
          await open(tab, 2_000);
          await ask(tab);
          await waitUntil(
            () => scene.going !== null && scene.stalled,
            "the run going quietly",
          );
          // The socket drops, and the gateway takes no socket for now.
          scene.refuseSockets = true;
          for (const socket of scene.sockets) socket.close();
          const line = tab.getByText(RECONNECTING_LINE);
          await line.first().waitFor({ timeout: 15_000 });
          await expectSettled(() =>
            tab.getByRole("button", { name: "Stop the Bot" }).count(),
          ).toBe(1);
          // While it says it is reconnecting, no stopped notice beside it.
          await expectSettled(() =>
            tab.getByTestId("transcript-stopped").count(),
          ).toBe(0);
          await shoot(tab, shot("stall-1-reconnecting"));

          scene.refuseSockets = false;
          unstall();
          await tab.getByText(`${WORKING}${REST}`).waitFor({ timeout: 15_000 });
          await line.first().waitFor({ state: "detached", timeout: 15_000 });
          await tab
            .getByRole("button", { name: "Stop the Bot" })
            .waitFor({ state: "detached" });
          await shoot(tab, shot("stall-2-answered"));
          await expectSettled(() =>
            tab.getByTestId("transcript-stopped").count(),
          ).toBe(0);
          expect(await togetherSeen(tab)).toBe(0);
        }, 90_000);

        test(`a run that ended unheard says so with no Stop, and says it again after a reload, in ${engine}, ${window.width}px`, async () => {
          scene = freshScene(true);
          const tab = await page();
          await open(tab, 2_000);
          await ask(tab);
          const notice = tab
            .getByTestId("transcript-stopped")
            .getByText(RUN_ENDED_UNHEARD);
          await notice.waitFor({ timeout: 20_000 });
          await tab
            .getByRole("button", { name: "Stop the Bot" })
            .waitFor({ state: "detached" });
          await shoot(tab, shot("unheard-1-live"));
          expect(await togetherSeen(tab)).toBe(0);

          // The gateway is back; the run's end was never delivered, and the server keeps it failed.
          scene.stalled = false;
          await tab.reload();
          await watchStopAndNotice(tab);
          await tab.getByText(WORKING).first().waitFor({ timeout: 15_000 });
          await notice.waitFor({ timeout: 20_000 });
          await shoot(tab, shot("unheard-2-reloaded"));
          await expectSettled(() =>
            tab.getByRole("button", { name: "Stop the Bot" }).count(),
          ).toBe(0);
          /*
           * Nothing still says the Bot is on it beside the notice: no live line. The "…" under the
           * Bot's words is that message's own "Response options" menu, drawn under every answer.
           */
          await expectSettled(() =>
            tab.locator(".tool-line-running").count(),
          ).toBe(0);
          await expectSettled(() =>
            tab.getByRole("button", { name: "Response options" }).count(),
          ).toBeGreaterThan(0);
          expect(await togetherSeen(tab)).toBe(0);
        }, 90_000);
      }
  },
);
