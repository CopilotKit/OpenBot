import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { PAGE_ROWS } from "@/components/channels/transcript-pages";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Going back to a conversation replays only what is new, in a real browser.
 *
 * Seen on OpenBot Cloud: every time a person went back to a conversation, the gateway replayed every
 * run of its thread from the start, about 42 KB a run, megabytes for a long one, on every click.
 * The gateway resumes a thread from the last event a browser says it has (`last_seen_event_id` on
 * the join), and the SDK's agent remembers that event, but the conversation was given a new agent
 * each time it was opened, which remembered nothing. The conversation's agent is kept now
 * (`lib/copilot/kept-agents.ts`), and its join names where it left off.
 *
 * The real sidebar and the real conversation, in the app's frame, from conversation-switch's
 * fixture. The thread's gateway is a Phoenix socket served here, and it does what the real one does
 * with a join's cursor: it sends the events after it, or every event when the join names none. The
 * person opens a conversation of many runs, goes to another, and comes back, with real clicks.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/conversation-resume.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as conversation-resume-<step>-<engine>-<theme>.png.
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
const origin = () => `http://127.0.0.1:${port}`;
const ORGANIZATION = "/api/v2/organizations/default";

const DESIGN_THREAD = "design-thread";
const NOTES_THREAD = "notes-thread";

/** How many runs the conversation has had, each a question answered. */
const RUNS = 20;
const answerOf = (run: number) =>
  `Answer number ${run} about the landing page.`;
const questionOf = (run: number) =>
  `Question number ${run} about the landing page.`;

/** The last answer as the thread holds it once it has been stored again while the person was away. */
const REVISED_LAST_ANSWER = `Answer number ${RUNS - 1}, revised, about the landing page.`;

/**
 * Whether the design thread has been stored again since it was first opened: its last answer
 * revised, and every event under a new id, so the place a kept agent names is no longer there.
 */
let restored = false;
const lastAnswer = () => (restored ? REVISED_LAST_ANSWER : answerOf(RUNS - 1));

/** One finished run of a thread, as the gateway stores and replays it. */
function runEvents(threadId: string, run: number, answer: string) {
  const runId = `${threadId}-run-${run}`;
  const messageId = `${threadId}-answer-${run}`;
  const stored = threadId === DESIGN_THREAD && restored ? "-restored" : "";
  const at = (seq: number, fields: Record<string, unknown>) => ({
    ...fields,
    threadId,
    runId,
    run_id: runId,
    metadata: {
      cpki_event_id: `${threadId}${stored}-${run}-${seq}`,
      cpki_event_seq: seq,
    },
  });
  return [
    at(0, { type: "RUN_STARTED" }),
    at(1, { type: "TEXT_MESSAGE_START", messageId, role: "assistant" }),
    at(2, { type: "TEXT_MESSAGE_CONTENT", messageId, delta: answer }),
    at(3, { type: "TEXT_MESSAGE_END", messageId }),
    at(4, { type: "RUN_FINISHED" }),
  ];
}

/** Every event a thread holds, in the order the gateway delivers them. */
function threadEvents(threadId: string): ReturnType<typeof runEvents> {
  if (threadId === NOTES_THREAD)
    return runEvents(NOTES_THREAD, 0, "Here are the notes.");
  return Array.from({ length: RUNS }, (_, run) =>
    runEvents(
      DESIGN_THREAD,
      run,
      run === RUNS - 1 ? lastAnswer() : answerOf(run),
    ),
  ).flat();
}
const eventId = (event: { metadata: { cpki_event_id: string } }) =>
  event.metadata.cpki_event_id;
/** The design thread's last event as it was first opened, which a kept agent resumes from. */
const LAST_DESIGN_EVENT = `${DESIGN_THREAD}-${RUNS - 1}-4`;

/** The thread's store: each question and its answer. */
function storedMessages(threadId: string) {
  if (threadId === NOTES_THREAD)
    return [
      { id: "notes-asked", role: "user", content: "Notes from today?" },
      {
        id: `${NOTES_THREAD}-answer-0`,
        role: "assistant",
        content: "Here are the notes.",
      },
    ];
  return Array.from({ length: RUNS }, (_, run) => [
    { id: `design-asked-${run}`, role: "user", content: questionOf(run) },
    {
      id: `${DESIGN_THREAD}-answer-${run}`,
      role: "assistant",
      content: run === RUNS - 1 ? lastAnswer() : answerOf(run),
    },
  ]).flat();
}

/**
 * Each join of a thread: the cursor it named, how many of the thread's events it was sent, and
 * `found: false` where the gateway said it could not find that cursor.
 */
type Join = { cursor: string | null; replayed: number; found?: false };
let joins: Record<string, Join[]> = {};
/** The cursor each `/connect` request named, by thread. */
let connectCursors: Record<string, (string | null)[]> = {};

/**
 * What the gateway does with the cursor a join names.
 *
 * - `resumes`: sends the events after it.
 * - `replays-all`: a gateway older than resuming, which replays every event whatever is named.
 * - `cursor-not-found`: Intelligence #2594. A cursor it does not have gets no events of the past and
 *   `cursorFound: false` on `replay_complete`; a join that names none is sent every event.
 */
type Gateway = "resumes" | "replays-all" | "cursor-not-found";
let gatewayIs: Gateway = "resumes";

/** What the gateway sends a join, then that the replay is complete and the thread idle. */
function replay(
  threadId: string,
  cursor: string | null,
  send: (name: string, payload: unknown) => void,
) {
  const events = threadEvents(threadId);
  const found =
    cursor === null ? -1 : events.findIndex((e) => eventId(e) === cursor);
  const lost = cursor !== null && found === -1;
  const after =
    gatewayIs === "replays-all" || cursor === null
      ? events
      : lost && gatewayIs === "cursor-not-found"
        ? []
        : events.slice(found + 1);
  for (const one of after) send("ag_ui_event", one);
  const said = lost && gatewayIs === "cursor-not-found";
  joins[threadId] = [
    ...(joins[threadId] ?? []),
    {
      cursor,
      replayed: after.length,
      ...(said ? { found: false as const } : {}),
    },
  ];
  const latest = events[events.length - 1];
  const latestEventId = latest ? eventId(latest) : null;
  send("replay_complete", {
    latestEventId,
    ...(said ? { cursorFound: false } : {}),
  });
  send("stream_idle", { latestEventId });
}

const BOT = {
  ...getGetBotResponseMock().bot,
  id: "design-bot",
  name: "Design Bot",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};
const NOTES_BOT = { ...BOT, id: "notes-bot", name: "Notes Bot" };
const threadOfBot = (botId: string) =>
  botId === "design-bot" ? DESIGN_THREAD : NOTES_THREAD;

let port = 0;
let server: ReturnType<typeof Bun.serve> | undefined;

/** What the server answers a request: a status and a body, or nothing for an address it does not have. */
function answer(path: string): { status?: number; json?: unknown } | undefined {
  if (path === "/api/copilotkit/info")
    return {
      json: {
        version: "fixture",
        agents: {
          "design-bot": { description: "Fixture", capabilities: {} },
          "notes-bot": { description: "Fixture", capabilities: {} },
          "long-bot": { description: "Fixture", capabilities: {} },
        },
        mode: "intelligence",
        intelligence: { wsUrl: `ws://127.0.0.1:${port}/client` },
        telemetryDisabled: true,
      },
    };
  const connect = path.match(/\/agent\/([^/]+)\/connect$/);
  if (connect) {
    const threadId = threadOfBot(connect[1]);
    return {
      json: {
        threadId,
        runId: null,
        joinToken: "join-token",
        realtime: {
          clientUrl: `ws://127.0.0.1:${port}/client`,
          topic: `thread:${threadId}`,
        },
      },
    };
  }
  const joinToken = path.match(/\/conversations\/([^/]+)\/join-tokens$/);
  if (joinToken) {
    const threadId =
      joinToken[1] === "design-conversation" ? DESIGN_THREAD : NOTES_THREAD;
    return {
      status: 201,
      json: {
        joinToken: "join-token",
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
        threadId,
        runId: null,
        realtime: {
          clientUrl: `ws://127.0.0.1:${port}/client`,
          topic: `thread:${threadId}`,
        },
      },
    };
  }
  const bot = path.match(/\/bots\/([^/]+)$/);
  if (bot) return { json: { bot: bot[1] === "notes-bot" ? NOTES_BOT : BOT } };
  if (path === `${ORGANIZATION}/bots`)
    return { json: { bots: [BOT, NOTES_BOT], nextCursor: null } };
  if (/\/bots\/[^/]+\/grants$/.test(path)) return { json: botGrantsBody() };
  if (/\/bots\/[^/]+\/components$/.test(path))
    return { json: { components: [], nextCursor: null } };
  if (/\/computers\/[^/]+\/control$/.test(path))
    return {
      json: {
        holder: "bot",
        since: "2026-11-23T20:00:00.000Z",
        requested: false,
      },
    };
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return { json: { capabilities: {}, enforced: false } };
  if (path === `${ORGANIZATION}/people/me`)
    return {
      json: {
        person: personBody({
          id: "dana",
          name: "Dana Reyes",
          email: "dana.reyes@northwind.example",
          role: "admin",
        }),
        openbotVersion: "v1.2.0",
      },
    };
  if (path === `${ORGANIZATION}/deployment`)
    return {
      json: {
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        authProviders: [],
        ssoConfigured: false,
        ssoRequired: false,
      },
    };
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return { status: 204 };
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return { json: { sessions: [], nextCursor: null } };
  const thread = path.match(/\/threads\/([^/]+)\/messages$/);
  if (thread)
    return {
      json: { messages: storedMessages(decodeURIComponent(thread[1])) },
    };
  return undefined;
}

/** conversation-switch's fixture, bundled for the browser. `@/lib/marks` is Vite's, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "conversation-switch.fixture.tsx")],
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
let script: string;

function html(theme: string): string {
  return `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`;
}

async function reply(request: Request, url: URL): Promise<Response> {
  const path = url.pathname;
  if (path === "/conversation.js")
    return new Response(script, {
      headers: { "content-type": "text/javascript" },
    });
  if (path.startsWith("/files/")) {
    const font = join(
      packageDir("@fontsource-variable/inter"),
      "files",
      path.split("/").pop() ?? "",
    );
    if (existsSync(font)) return new Response(Bun.file(font));
  }
  if (path.startsWith("/api/")) {
    const connect = path.match(/\/agent\/([^/]+)\/connect$/);
    if (connect) {
      const body = (await request.json().catch(() => ({}))) as {
        lastSeenEventId?: string | null;
      };
      const threadId = threadOfBot(connect[1]);
      connectCursors[threadId] = [
        ...(connectCursors[threadId] ?? []),
        body.lastSeenEventId ?? null,
      ];
    }
    const said = answer(path);
    if (!said) return Response.json({ detail: "Not found." }, { status: 404 });
    return said.json === undefined
      ? new Response(null, { status: said.status ?? 200 })
      : Response.json(said.json, { status: said.status ?? 200 });
  }
  return new Response(html(url.searchParams.get("theme") ?? "light"), {
    headers: { "content-type": "text/html" },
  });
}

type Frame = [string | null, string | null, string, string, unknown];

beforeAll(async () => {
  if (!asked) return;
  server = Bun.serve<{ open: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, bun) {
      const url = new URL(request.url);
      if (request.headers.get("upgrade") === "websocket")
        return bun.upgrade(request, { data: { open: true } })
          ? undefined
          : new Response("upgrade failed", { status: 400 });
      return reply(request, url);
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
        const send = (event: string, sent: unknown) => {
          if (socket.data.open && socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, topic, event, sent]));
        };
        const params = (payload ?? {}) as { last_seen_event_id?: unknown };
        const cursor =
          typeof params.last_seen_event_id === "string"
            ? params.last_seen_event_id
            : null;
        replay(topic.replace(/^thread:/, ""), cursor, send);
      },
    },
  });
  port = server.port ?? 0;
  script = await bundle();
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
  server?.stop(true);
}, BROWSER_TEARDOWN_MS);

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * The app's stylesheet for everything now on the page. Always, not only for a screenshot: how many
 * rows the transcript draws depends on how tall they are (`transcript-pages.ts`), and the app is
 * never drawn unstyled.
 */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

async function shoot(page: Page, step: string, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `conversation-resume-${step}-${name}.png`),
  });
}

/** How many times each answer is drawn in the conversation on screen, of the rows it has drawn. */
async function answersDrawn(page: Page): Promise<number[]> {
  const text = (await page.locator("main").last().innerText()).replace(
    /\s+/g,
    " ",
  );
  return Array.from(
    { length: RUNS },
    (_, run) => text.split(answerOf(run)).length - 1,
  );
}

async function switchTo(page: Page, summary: string) {
  await page
    .getByRole("link", { name: new RegExp(summary) })
    .first()
    .click();
}

/*
 * Against each gateway:
 *
 * - one that resumes from the place named, which sends nothing of the past again;
 * - one that replays all of it anyway (older than resuming): the conversation the agent already
 *   holds is drawn again from that replay, not doubled by it, as it was for a new agent;
 * - one that cannot find the place, because the thread was stored again while the person was away,
 *   and says so (`cursorFound: false`, Intelligence #2594): the view the agent held is dropped and
 *   the thread joined again from nothing, so the conversation reads as the thread holds it now.
 */
const GATEWAYS: readonly {
  is: Gateway;
  title: string;
  /** Each join of the conversation, from the opening to the return. */
  joins: Join[];
}[] = [
  {
    is: "resumes",
    title: "replays only what is new, not every run of it again",
    joins: [
      { cursor: null, replayed: RUNS * 5 },
      { cursor: LAST_DESIGN_EVENT, replayed: 0 },
    ],
  },
  {
    is: "replays-all",
    title:
      "draws each answer once, from a gateway that has forgotten the place and replays it all",
    joins: [
      { cursor: null, replayed: RUNS * 5 },
      { cursor: LAST_DESIGN_EVENT, replayed: RUNS * 5 },
    ],
  },
  {
    is: "cursor-not-found",
    title:
      "drops what it showed and joins again from nothing, when the gateway cannot find the place",
    joins: [
      { cursor: null, replayed: RUNS * 5 },
      { cursor: LAST_DESIGN_EVENT, replayed: 0, found: false },
      { cursor: null, replayed: RUNS * 5 },
    ],
  },
];

describe.skipIf(!asked)("going back to a conversation", () => {
  for (const gateway of GATEWAYS)
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        test(`${gateway.title}, in ${engine}, ${theme}`, async () => {
          joins = {};
          connectCursors = {};
          gatewayIs = gateway.is;
          restored = false;
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: { width: 1280, height: 800 },
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          // Closed when the test ends, however it ends: a wait that never ends never reaches a `finally`.
          atTestEnd(() => page.close());
          page.on("pageerror", (error) => console.error(error));
          const name = `${gateway.is}-${engine}-${theme}`;
          // Opened: the whole thread, every run of it, as there is nothing on this page yet.
          await page.goto(
            `${origin()}/channel/design-conversation?theme=${theme}`,
          );
          await page.getByText(answerOf(RUNS - 1)).waitFor({ timeout: 15_000 });
          await waitUntil(
            () => (joins[DESIGN_THREAD]?.length ?? 0) >= 1,
            "the conversation's first join",
            { every: 100 },
          );
          expect(joins[DESIGN_THREAD]).toEqual([
            { cursor: null, replayed: RUNS * 5 },
          ]);
          await sleep(1_500);
          await style(page);
          await shoot(page, "opened", name);

          // To another conversation, and back.
          await switchTo(page, "Meeting notes");
          await page.getByText("Here are the notes.").waitFor();
          // Stored again meanwhile, where the gateway cannot find the place: its last answer revised.
          restored = gateway.is === "cursor-not-found";
          await switchTo(page, "Three landing page directions");
          await waitUntil(
            () => (joins[DESIGN_THREAD]?.length ?? 0) >= gateway.joins.length,
            () =>
              `${gateway.joins.length} joins of the conversation (so far ${JSON.stringify(joins[DESIGN_THREAD])})`,
            { every: 100 },
          );
          await page.getByText(lastAnswer()).waitFor();
          // Past any read of the history or join the return may still make.
          await sleep(1_500);
          await style(page);
          await shoot(page, "back", name);

          // The return named where the conversation left off; a gateway that knows it sent none of
          // the runs again.
          console.log(
            `[${name}] joins of the conversation:`,
            JSON.stringify(joins[DESIGN_THREAD]),
            "connect cursors:",
            JSON.stringify(connectCursors[DESIGN_THREAD]),
          );
          expect(joins[DESIGN_THREAD]).toEqual(gateway.joins);
          expect(connectCursors[DESIGN_THREAD]?.[1]).toBe(LAST_DESIGN_EVENT);
          // And it reads as a conversation opened again always has: its newest page, each answer
          // once, the last as the thread holds it now and never as it was.
          expect(await answersDrawn(page)).toEqual(
            Array.from({ length: RUNS }, (_, run) =>
              run === RUNS - 1 && restored
                ? 0
                : run >= RUNS - PAGE_ROWS / 2
                  ? 1
                  : 0,
            ),
          );
          await expectSettled(
            async () => await page.getByText(lastAnswer()).count(),
          ).toBe(1);

          // A reload has nothing kept: the thread is replayed whole, as on any first opening.
          const before = joins[DESIGN_THREAD]?.length ?? 0;
          await page.reload();
          await waitUntil(
            () => (joins[DESIGN_THREAD]?.length ?? 0) > before,
            "the conversation joined again after the reload",
            { every: 100 },
          );
          expect(joins[DESIGN_THREAD]?.[before]).toEqual({
            cursor: null,
            replayed: RUNS * 5,
          });
          await page.getByText(lastAnswer()).waitFor();
        }, 90_000);
});
