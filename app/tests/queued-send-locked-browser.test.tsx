import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Send now into a conversation the backend still holds, through the backend's event store, in a
 * real browser: the path OpenBot Cloud runs.
 *
 * FOUND ON OPENBOT CLOUD, 2026-12-05. A person pressed Send now on a queued message. The Stop went
 * to the run over the conversation's socket only, so the server carried the stopped turn on in a
 * run of its own, which held the conversation's lock. The queued message was sent at once, the
 * runtime refused it 409 ("Thread lock denied"), and CopilotKit's client turned that into "Thread
 * <id> is locked", which the conversation showed under the message, word for word. The message
 * stayed on screen as sent, a second copy waited as queued, and nothing ran until it was typed
 * again.
 *
 * Here: the real conversation in the app's frame (run-ended-unheard.fixture.tsx) with the app's
 * runtime client in Intelligence mode, against a server on this machine that answers as the
 * runtime and the thread's gateway do. A Stop comes as `stop_run` on the socket; the run ends
 * cancelled, and the thread stays locked a moment after it, as the carried run held it. A run asked
 * for while it is locked is answered 409 "Thread lock denied", as the runtime answers it.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/queued-send-locked-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as queued-locked-<step>-<engine>-<width>.png.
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

const ASKED = "Draft the launch plan for the spring release.";
const WORKING = "Working through the launch plan";
const FOLLOW = "Use the March numbers instead.";
const ANSWERED = "Done. The plan now uses the March numbers.";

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

/** One run on the thread: its events so far, and whether it is over. */
type Run = { id: string; events: unknown[]; over: boolean };

type Scene = {
  /** Every run the runtime took, by the person's last words in it. */
  runs: { runId: string; last: unknown }[];
  /** How many runs were refused 409 because the thread was locked. */
  refused: number;
  /** Stops: `stop_run` on the socket, and the runtime's Stop route. */
  stopRuns: number;
  stopRoutes: number;
  /** The run the page's channel follows, and who is joined to it. */
  current: Run | null;
  listeners: Set<Send>;
  /** A run still going on the server, as a join token names it. */
  going: string | null;
  /** The thread's lock is held: a run asked for now is refused. */
  locked: boolean;
  stored: unknown[];
  tokens: Set<string>;
};
let scene: Scene;
const freshScene = (): Scene => ({
  runs: [],
  refused: 0,
  stopRuns: 0,
  stopRoutes: 0,
  current: null,
  listeners: new Set(),
  going: null,
  locked: false,
  stored: [],
  tokens: new Set(),
});

let origin = "";
let minted = 0;
let seq = 0;

/** A fresh join token, as the runtime hands one out on every run, connect and join-token ask. */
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

/** Put an event on the run, numbered as the gateway numbers them, and send it to whoever listens. */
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

function idle(run: Run) {
  for (const send of scene.listeners)
    send("stream_idle", { latestEventId: `event-${seq}` });
  if (scene.current === run) scene.listeners.clear();
}

/** A run asked for: the person's long one is held until stopped; the next one answers at once. */
function start(input: {
  runId: string;
  messages: { id: string; role: string; content?: unknown }[];
}) {
  const person = input.messages.filter((message) => message.role === "user");
  const last = person.at(-1)?.content;
  scene.runs.push({ runId: input.runId, last });
  const run: Run = { id: input.runId, events: [], over: false };
  scene.current = run;
  scene.going = run.id;
  scene.locked = true;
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
    }, 150);
    return;
  }
  const messageId = `reply-${run.id}`;
  scene.stored = [
    ...scene.stored,
    ...person.slice(-1),
    { id: messageId, role: "assistant", content: ANSWERED },
  ];
  setTimeout(() => {
    emit(run, { type: "RUN_STARTED" });
    emit(run, { type: "TEXT_MESSAGE_START", messageId, role: "assistant" });
    emit(run, {
      type: "TEXT_MESSAGE_CONTENT",
      messageId,
      delta: ANSWERED,
    });
    emit(run, { type: "TEXT_MESSAGE_END", messageId });
    emit(run, { type: "RUN_FINISHED" });
    run.over = true;
    scene.going = null;
    scene.locked = false;
    idle(run);
  }, 150);
}

/**
 * A Stop, as the runtime carries it out: the run ends cancelled. The thread stays held a moment
 * after, as the run the server carried the stopped turn on in held it on OpenBot Cloud: going for
 * 0.3 s, and locked for 2.5 s.
 */
function stopped() {
  const run = scene.current;
  if (!run || run.over) return;
  emit(run, { type: "TEXT_MESSAGE_END", messageId: "working" });
  emit(run, { type: "RUN_FINISHED", outcome: { type: "cancelled" } });
  run.over = true;
  idle(run);
  const own = scene;
  own.going = "carried-on";
  setTimeout(() => {
    own.going = null;
  }, 300);
  setTimeout(() => {
    own.locked = false;
  }, 2_500);
}

function joined(send: Send, params: Record<string, unknown>) {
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
    // What the runtime answers a run while the thread's lock is held (`handlers/intelligence/run`).
    if (scene.locked) {
      scene.refused += 1;
      return json({ error: "Thread lock denied" }, 409);
    }
    start(await request.json());
    return json(credentials());
  }
  if (/\/agent\/[^/]+\/stop\//.test(path)) {
    scene.stopRoutes += 1;
    return json({ stopped: false, message: "No active run." });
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
      openbotVersion: "v1.2.11",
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
        runId: scene.going,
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
  // The server and the thread's gateway in one: the page, the API, the runtime, and Phoenix's JSON.
  server = Bun.serve<{ open: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request, bun) {
      const url = new URL(request.url);
      if (request.headers.get("upgrade") === "websocket") {
        const token = url.searchParams.get("join_token") ?? "";
        // A join token opens one socket, once, as the gateway takes it.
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
        // The browser's Stop, on the thread's channel (`stop_run` in @copilotkit/core).
        if (name === "stop_run") {
          scene.stopRuns += 1;
          stopped();
          return;
        }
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
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** Upstream's words for a held thread, or an id, anywhere on the page. */
async function rawWords(page: Page) {
  const text = (await page.locator("body").textContent()) ?? "";
  return {
    locked: /is locked|lock denied|already running/i.test(text),
    id: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(
      text,
    ),
  };
}

const windows = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

describe.skipIf(!asked)(
  "Send now into a conversation the backend still holds",
  () => {
    for (const engine of engines)
      for (const window of windows)
        test(`the Stop reaches the server's route, the message waits with no error and goes once, in ${engine}, ${window.width}px`, async () => {
          scene = freshScene();
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: window,
            reducedMotion: "reduce",
          });
          // Closed once the test ends, however it ends: a wait that never comes true never
          // reaches the `finally` below. A page already closed closes again quietly.
          atTestEnd(() => page.close());
          page.on("pageerror", (error) => console.error(error));
          const name = (step: string) =>
            `queued-locked-${step}-${engine}-${window.width}`;
          try {
            await page.goto(`${origin}/channel/${CONVERSATION}?quietMs=5000`);
            const box = page.getByRole("textbox", { name: "Message" });
            await box.click();
            await box.fill(ASKED);
            await page.getByRole("button", { name: "Send message" }).click();
            await page.getByText(WORKING).first().waitFor({ timeout: 15_000 });
            await box.click();
            await box.fill(FOLLOW);
            await page.getByRole("button", { name: "Queue message" }).click();
            await page
              .getByRole("button", {
                name: `Send queued message now: ${FOLLOW}`,
              })
              .click();

            // The Stop goes to the run on the socket.
            await waitUntil(
              () => scene.stopRuns > 0,
              "the Stop sent to the run on the socket",
            );
            expect(scene.stopRuns).toBe(1);

            // Waiting, with nothing said about why.
            await page.waitForTimeout(1_500);
            await shoot(page, name("1-waiting"));
            // And to the server's route, which takes the turn off the server's queue, so the server
            // does not carry the stopped turn on.
            expect(scene.stopRoutes).toBe(1);
            expect(await rawWords(page)).toEqual({ locked: false, id: false });
            await expectSettled(() =>
              page.getByTestId("transcript-stopped").count(),
            ).toBe(0);

            // Once the thread is free, it goes by itself, once.
            await page.getByText(ANSWERED).waitFor({ timeout: 20_000 });
            await page
              .getByRole("button", { name: `Remove queued message: ${FOLLOW}` })
              .waitFor({ state: "detached" });
            await page.waitForTimeout(1_000);
            await shoot(page, name("2-answered"));
            expect(scene.refused).toBeGreaterThan(0);
            expect(scene.runs.map((run) => run.last)).toEqual([ASKED, FOLLOW]);
            await expectSettled(() =>
              page.getByText(FOLLOW, { exact: true }).count(),
            ).toBe(1);
            expect(await rawWords(page)).toEqual({ locked: false, id: false });
            await expectSettled(() =>
              page.getByTestId("transcript-stopped").count(),
            ).toBe(0);
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
          } finally {
            await page.close();
          }
        }, 90_000);
  },
);
