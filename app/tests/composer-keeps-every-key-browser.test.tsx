import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { PREFERENCES_PATH, personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import {
  CONVERSATIONS_PATH,
  ORGANIZATION_PATH,
  ROUTE_PATH,
} from "./conversations-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * Every key typed in the message box lands where it was typed, and the caret stays after it.
 *
 * Reported by Atai on the web app and OpenBot Desktop: "the text area where you input the prompt
 * stutters in the middle of writing sometimes, which makes your text garbled", mostly while a Bot
 * answers. The caret jumped back while he typed, so letters landed out of order ("teh"), or the
 * whole message went in front of its first letter.
 *
 * The app's own screens (first-message-thinking.fixture.tsx: Home, a conversation, a group) in a
 * real browser, against a server at the API's addresses and shapes whose Bot streams its answer a
 * word at a time, as a model does. Typed with the keyboard while each thing that renders the screen
 * again happens: nothing (Home and a conversation, idle), the Bot's answer streaming in, the send
 * just made, a kept draft being put back as the conversation opens, a group's Bot answering, and
 * Home's box locked to a Bot. Each case checks the words read exactly as typed, the caret is where
 * the last key left it, the box was never drawn again from older words under the keys, and nothing
 * put the caret back by script while the keys went in.
 *
 * And a message written over several lines with a person's pauses, at a computer's width and a
 * phone's: Atai's second report, the caret jumping up a line after a second's pause even with the
 * Bot idle, on OpenBot Desktop and his phone (see the second `describe`).
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/composer-keeps-every-key-browser.test.tsx
 *
 * OPENBOT_TYPING_DELAY=<ms> types slower or faster than a key every 30 ms (120 is a person's pace).
 * OPENBOT_APP_THEME=dark draws the screens dark. OPENBOT_APP_SHOTS=<dir> saves each box as typed.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const THEME: "light" | "dark" =
  process.env.OPENBOT_APP_THEME === "dark" ? "dark" : "light";
const DELAY = Number(process.env.OPENBOT_TYPING_DELAY ?? 30);
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const EARLIER = "What is a spring tide?";
const EARLIER_ANSWER =
  "A spring tide is the large tide just after a new or full moon.";
const QUESTION = "And what is a neap tide?";
/** What is typed in every case. */
const SENTENCE =
  "Actually, make the second section shorter and keep the tone warm but direct";
/** A conversation's unsent message, kept from an earlier visit. */
const DRAFT = "Before that, one thing:";
/** What the Bot streams, a word every `WORD_MS`, until the test ends it. */
const ANSWER_WORDS = (
  "Here is a first pass at the landing page. The opening section leads with the promise in one " +
  "line and a single button, so the page says what it is before it asks for anything. The second " +
  "section walks through the three things a team does in its first week, each with a short " +
  "example drawn from a real conversation, and a picture of the screen it happens on."
).split(" ");
const FIRST_WORDS = "Here is a first pass";
const WORD_MS = 16;

const BOT = {
  ...getGetBotResponseMock().bot,
  id: "tide-bot",
  name: "Tide Clerk",
  title: "Harbour master",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  visibility: "public" as const,
  runsOnOpenBotModel: false,
  // The person's own General Assistant: where a message nobody was named for goes.
  packageBotId: "general-assistant" as string | null,
};
const OTHER_BOT = {
  ...BOT,
  packageBotId: null,
  id: "moon-bot",
  name: "Moon Reader",
  title: "Almanac keeper",
};

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

type GroupLine = {
  id: string;
  role: "person" | "bot";
  personId: string | null;
  botId: string | null;
  text: string;
  status: string;
  createdAt: string;
};

/** The streams go on until this is set, and stop by themselves after a minute. */
let streamsEnd = false;
let made = 0;
const conversations = new Map<string, { threadId: string; history: boolean }>();
const groups = new Map<string, GroupLine[]>();

function reset() {
  streamsEnd = false;
  conversations.clear();
  groups.clear();
  conversations.set("existing", {
    threadId: "thread-existing",
    history: true,
  });
  groups.set("existing-group", [
    line("p0", "person", null, EARLIER, -60_000),
    line("b0", "bot", BOT.id, EARLIER_ANSWER, -55_000),
  ]);
}

function line(
  id: string,
  role: GroupLine["role"],
  botId: string | null,
  text: string,
  ago = 0,
): GroupLine {
  return {
    id,
    role,
    personId: "dana",
    botId,
    text,
    status: "completed",
    createdAt: new Date(Date.now() + ago).toISOString(),
  };
}

/** The words of the answer so far, from the start again when they run out. */
function* words() {
  for (let i = 0; ; i++) yield ANSWER_WORDS[i % ANSWER_WORDS.length];
}

function sse(events: () => AsyncGenerator<Record<string, unknown>>) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        for await (const event of events())
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
          );
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** The Bot's run: its answer streamed a word at a time until the test ends it. */
function run(threadId: string, runId: string): Response {
  return sse(async function* () {
    await pause(150);
    yield { type: "RUN_STARTED", threadId, runId };
    const messageId = `${runId}-answer`;
    yield { type: "TEXT_MESSAGE_START", messageId, role: "assistant" };
    const until = Date.now() + 60_000;
    let first = true;
    for (const word of words()) {
      if (streamsEnd || Date.now() > until) break;
      yield {
        type: "TEXT_MESSAGE_CONTENT",
        messageId,
        delta: first ? word : ` ${word}`,
      };
      first = false;
      await pause(WORD_MS);
    }
    yield { type: "TEXT_MESSAGE_END", messageId };
    yield { type: "RUN_FINISHED", threadId, runId };
  });
}

/** A group's Bot answering: its line grows a word at a time, read by the group as it polls. */
async function groupTurn(lines: GroupLine[], messageId: string) {
  await pause(150);
  const reply: GroupLine = {
    ...line(`${messageId}:${BOT.id}`, "bot", BOT.id, ""),
    status: "running",
  };
  lines.push(reply);
  const until = Date.now() + 60_000;
  for (const word of words()) {
    if (streamsEnd || Date.now() > until) break;
    reply.text = reply.text ? `${reply.text} ${word}` : word;
    await pause(WORD_MS);
  }
  reply.status = "completed";
}

function conversationBody(id: string) {
  const group = groups.has(id);
  return {
    id,
    name: group ? `${BOT.name}, ${OTHER_BOT.name}` : BOT.name,
    botIds: group ? [BOT.id, OTHER_BOT.id] : [BOT.id],
    threadId: conversations.get(id)?.threadId ?? `thread-${id}`,
    active: true,
    lastMessageAt: null,
  };
}

async function answer(request: Request, path: string): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT.id]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (/\/agent\/[^/]+\/run$/.test(path)) {
    const body = (await request.json()) as { threadId: string; runId: string };
    return run(body.threadId, body.runId);
  }
  if (/\/agent\/[^/]+\/connect$/.test(path)) {
    // The thread's replay, taking a moment as OpenBot Cloud's does, with nothing running in it.
    const body = (await request.json()) as { threadId: string };
    const history = [...conversations.values()].find(
      (one) => one.threadId === body.threadId,
    )?.history;
    return sse(async function* () {
      await pause(800);
      yield { type: "RUN_STARTED", threadId: body.threadId, runId: "replay" };
      yield {
        type: "MESSAGES_SNAPSHOT",
        messages: history
          ? [
              { id: "earlier-asked", role: "user", content: EARLIER },
              {
                id: "earlier-answer",
                role: "assistant",
                content: EARLIER_ANSWER,
              },
            ]
          : [],
      };
      yield { type: "RUN_FINISHED", threadId: body.threadId, runId: "replay" };
    });
  }
  await pause(120);
  if (path === ROUTE_PATH && request.method === "POST")
    return json({
      botId: BOT.id,
      name: BOT.name,
      reason: "matched",
      fallback: false,
      viaMention: false,
    });
  if (path === CONVERSATIONS_PATH && request.method === "POST") {
    const body = (await request.json()) as { group?: boolean };
    made += 1;
    const id = `conversation-${made}`;
    conversations.set(id, { threadId: `thread-${made}`, history: false });
    if (body.group) groups.set(id, []);
    return json({ conversation: conversationBody(id) }, 201);
  }
  const groupRead = path.match(/\/conversations\/([^/]+)\/(members|messages)$/);
  const lines = groupRead ? groups.get(groupRead[1]) : undefined;
  if (groupRead && lines) {
    if (groupRead[2] === "members")
      return json({
        members: [
          ...[BOT, OTHER_BOT].map((bot) => ({
            kind: "bot",
            id: bot.id,
            name: bot.name,
          })),
          {
            kind: "person",
            id: "dana",
            name: "Dana Reyes",
            email: "dana.reyes@northwind.example",
            creator: true,
          },
        ],
        nextCursor: null,
      });
    if (request.method === "POST") {
      const body = (await request.json()) as { id: string; text: string };
      lines.push(line(body.id, "person", null, body.text));
      void groupTurn(lines, body.id);
      return json({ id: body.id, queued: true }, 202);
    }
    return json({
      messages: lines.map((one) => ({ ...one })).reverse(),
      nextCursor: null,
    });
  }
  const conversation = path.match(/\/conversations\/([^/]+)$/);
  if (
    conversation &&
    (conversations.has(conversation[1]) || groups.has(conversation[1]))
  )
    return json({ conversation: conversationBody(conversation[1]) });
  if (path === CONVERSATIONS_PATH)
    return json({
      conversations: [...conversations.keys()].map((id) => ({
        ...conversationBody(id),
        summary: null,
        lastMessage: null,
        lastMessageBotId: null,
        createdAt: "2026-11-27T10:00:00.000Z",
        pinned: false,
        lastReadAt: null,
      })),
      nextCursor: null,
    });
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  const thread = path.match(/\/threads\/([^/]+)\/messages$/);
  if (thread) {
    const one = [...conversations.values()].find(
      (entry) => entry.threadId === decodeURIComponent(thread[1]),
    );
    return json({
      messages: one?.history
        ? [
            { id: "earlier-asked", role: "user", content: EARLIER },
            {
              id: "earlier-answer",
              role: "assistant",
              content: EARLIER_ANSWER,
            },
          ]
        : [],
    });
  }
  if (path === `${ORGANIZATION_PATH}/bots`)
    return json({ bots: [BOT, OTHER_BOT], nextCursor: null });
  if (path === `${ORGANIZATION_PATH}/bots/${BOT.id}`) return json({ bot: BOT });
  if (path === `${ORGANIZATION_PATH}/bots/${OTHER_BOT.id}`)
    return json({ bot: OTHER_BOT });
  if (/\/bots\/[^/]+\/grants$/.test(path)) return json(botGrantsBody());
  if (/\/bots\/[^/]+\/components$/.test(path))
    return json({ components: [], nextCursor: null });
  if (path === PREFERENCES_PATH) return json({});
  if (path === `${ORGANIZATION_PATH}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (path === `${ORGANIZATION_PATH}/people/me`)
    return json({
      person: personBody({
        id: "dana",
        name: "Dana Reyes",
        email: "dana.reyes@northwind.example",
        role: "admin",
      }),
      openbotVersion: "v1.2.12",
    });
  if (path === `${ORGANIZATION_PATH}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
    });
  return Response.json(
    { status: 404, detail: "Not found." },
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "first-message-thinking.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    external: ["maplibre-gl"],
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
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  return entry.text();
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
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

function sources(dir: string): string[] {
  return readdirSync(join(APP, "src", dir), { withFileTypes: true }).flatMap(
    (entry) =>
      entry.isDirectory()
        ? sources(join(dir, entry.name))
        : entry.name.endsWith(".tsx")
          ? [join(dir, entry.name)]
          : [],
  );
}

async function stylesheet(): Promise<string> {
  const classes = [
    ...sources("components"),
    "routes/_authed/_app/index.tsx",
    "routes/_authed/_app/start.$startId.tsx",
    "routes/_authed/_app/channel/new.tsx",
    "routes/_authed/_app/channel/$channelId.tsx",
    "routes/_authed/_app/group/$channelId.tsx",
  ].flatMap((file) =>
    readFileSync(join(APP, "src", file), "utf8").split(/[\s"'`{}]+/),
  );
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
  return compiler.build([...new Set(classes)]);
}

let port = 0;
let server: ReturnType<typeof Bun.serve> | undefined;
const browsers = new Map<string, Browser>();
let script: string;
let css: string;

async function reply(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/screens.js")
    return new Response(script, {
      headers: { "content-type": "text/javascript" },
    });
  if (path === "/chunks/start.js")
    return new Response("export {};", {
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
  if (path.startsWith("/api/")) return answer(request, path);
  return new Response(
    `<!doctype html><html lang="en" class="${THEME}" style="color-scheme: ${THEME}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    { headers: { "content-type": "text/html" } },
  );
}

beforeAll(async () => {
  if (!asked) return;
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 120,
    fetch: reply,
  });
  port = server.port ?? 0;
  [script, css] = await Promise.all([bundle(), stylesheet()]);
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 180_000);

afterAll(async () => {
  streamsEnd = true;
  for (const browser of browsers.values()) await browser.close();
  server?.stop(true);
}, 30_000);

/** A conversation's kept draft, as `saved-draft.ts` writes it for Dana in the default organization. */
function keptDraft(conversationId: string, words: string) {
  return {
    key: `openbot:composer-draft:default:dana:${encodeURIComponent(`conversation:${conversationId}`)}`,
    value: JSON.stringify({
      segments: [{ type: "text", text: words }],
      staged: [],
      heldFiles: 0,
      savedAt: Date.now(),
    }),
  };
}

/** A phone: its width, and a finger for a pointer, so the box takes Return as a new line. */
const PHONE = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
} as const;

async function open(
  engine: string,
  path: string,
  draft?: { key: string; value: string },
  phone = false,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    ...(phone ? PHONE : { viewport: { width: 1280, height: 860 } }),
    colorScheme: THEME,
  });
  page.on("pageerror", (error) => console.error(error));
  if (draft)
    await page.addInitScript(
      ({ key, value }) => localStorage.setItem(key, value),
      draft,
    );
  await page.goto(`http://127.0.0.1:${port}${path}`);
  await box(page).waitFor();
  return page;
}

const box = (page: Page) => page.getByRole("textbox", { name: "Message" });

/**
 * Watch the box from here on: every time its words were drawn again from scratch (its children
 * taken out and put back) rather than typed into, with the words it was drawn with. prompt-area
 * draws the box this way only when its words are set from outside, so while somebody types,
 * nothing should.
 */
async function watchRedraws(page: Page) {
  await box(page).evaluate((element) => {
    /*
     * And every time something in the page put the caret or the selection in the box itself, by
     * script. A person's keys move the caret in the browser and never come through here. The
     * system's own text services (Apple's inline predictions, iOS autocorrect and predictive text, a
     * phone keyboard's suggestions) keep their place against the text node before the caret, and a
     * page that sets the selection or swaps that node under them makes the next word land
     * somewhere else: WebKit bug 265674, and WebKit's own notes on inline predictions. So while
     * somebody types, nothing should, as a ProseMirror or Lexical editor doesn't.
     */
    const placed = { count: 0 };
    const inBox = (node: Node | null | undefined) =>
      Boolean(node && element.contains(node));
    const selection = Selection.prototype;
    const addRange = selection.addRange;
    selection.addRange = function (range: Range) {
      if (inBox(range.startContainer)) placed.count += 1;
      return addRange.call(this, range);
    };
    const setBaseAndExtent = selection.setBaseAndExtent;
    selection.setBaseAndExtent = function (
      ...args: Parameters<Selection["setBaseAndExtent"]>
    ) {
      if (inBox(args[0])) placed.count += 1;
      return setBaseAndExtent.apply(this, args);
    };
    const collapse = selection.collapse;
    selection.collapse = function (...args: Parameters<Selection["collapse"]>) {
      if (inBox(args[0])) placed.count += 1;
      return collapse.apply(this, args);
    };
    (window as unknown as { caretPlaced: typeof placed }).caretPlaced = placed;
    /*
     * The box emptied and drawn again from the words it was given (prompt-area takes every child
     * out, then puts the words back): with the words it held before, and after. A line break
     * typed in the box takes out the box's own end-of-line marker, which the `redraws` below
     * count; this counts only the box written from outside.
     */
    const wiped: string[] = [];
    const removeChild = element.removeChild.bind(element);
    let held: string | null = null;
    element.removeChild = <T extends Node>(child: T): T => {
      held ??= element.textContent ?? "";
      const removed = removeChild(child);
      if (element.childNodes.length === 0 && held) {
        const was = held;
        queueMicrotask(() => wiped.push(`${was} => ${element.textContent}`));
      }
      if (element.childNodes.length === 0) held = null;
      queueMicrotask(() => {
        held = null;
      });
      return removed;
    };
    (window as unknown as { wiped: string[] }).wiped = wiped;
    const redraws: string[] = [];
    new MutationObserver((records) => {
      if (
        records.some(
          (record) =>
            record.target === element && record.removedNodes.length > 0,
        )
      )
        redraws.push(element.textContent ?? "");
    }).observe(element, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    (window as unknown as { redraws: string[] }).redraws = redraws;
  });
}

/** The box's words, where the caret is in them, and every redraw since `watchRedraws`. */
function read(page: Page) {
  return box(page).evaluate((element) => {
    const selection = getSelection();
    let caret: number | null = null;
    if (
      selection?.rangeCount &&
      element.contains(selection.getRangeAt(0).startContainer)
    ) {
      const range = selection.getRangeAt(0);
      const before = document.createRange();
      before.selectNodeContents(element);
      before.setEnd(range.startContainer, range.startOffset);
      caret = before.toString().length;
    }
    const watched = window as unknown as {
      redraws: string[];
      wiped: string[];
      caretPlaced: { count: number };
    };
    return {
      text: element.textContent ?? "",
      caret,
      redraws: watched.redraws,
      wiped: watched.wiped,
      caretPlaced: watched.caretPlaced.count,
    };
  });
}

const type = (page: Page, words: string) =>
  page.keyboard.type(words, { delay: DELAY });

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}-${THEME}.png`) });
}

/**
 * The words typed, the caret after the last of them, and the box never drawn under the keys nor
 * its caret put back by script.
 */
async function expectTypedAsTyped(page: Page, expected: string) {
  const shown = await read(page);
  expect(shown.text).toBe(expected);
  expect(shown.caret).toBe(expected.length);
  expect(shown.redraws).toEqual([]);
  expect(shown.caretPlaced).toBe(0);
}

type Case = {
  name: string;
  path: string;
  draft?: { key: string; value: string };
  /** Brings the screen to the moment the case types in, with the caret where typing goes on. */
  before: (page: Page) => Promise<void>;
  /** What the box holds when the typing is done. */
  expected: string;
  /** Typed with the redraws watched. */
  typed?: string;
};

/** Sends a first message and waits for the Bot's answer to be streaming in under it. */
async function sendAndWaitForStream(page: Page) {
  await box(page).click();
  await page.keyboard.type(QUESTION);
  await page.keyboard.press("Enter");
  await page.getByText(FIRST_WORDS).first().waitFor({ timeout: 20_000 });
}

const CASES: Case[] = [
  {
    name: "Home, idle",
    path: "/",
    before: async (page) => {
      await still(page);
      await box(page).click();
    },
    expected: SENTENCE,
  },
  {
    name: "a conversation, idle",
    path: "/channel/existing",
    before: async (page) => {
      await page.getByText(EARLIER_ANSWER).first().waitFor();
      await still(page);
      await box(page).click();
    },
    expected: SENTENCE,
  },
  {
    name: "a conversation while the Bot's answer streams in",
    path: "/channel/existing",
    before: async (page) => {
      await page.getByText(EARLIER_ANSWER).first().waitFor();
      await sendAndWaitForStream(page);
    },
    expected: SENTENCE,
  },
  {
    name: "a conversation straight after Send, as the turn starts",
    path: "/channel/existing",
    before: async (page) => {
      await page.getByText(EARLIER_ANSWER).first().waitFor();
      await box(page).click();
      await page.keyboard.type(QUESTION);
      await page.keyboard.press("Enter");
      // The box empties as the message goes: from there on it is the next message being typed.
      await page.waitForFunction(
        () =>
          document
            .querySelector('[role="textbox"][aria-label="Message"]')
            ?.textContent?.trim() === "",
      );
    },
    expected: SENTENCE,
  },
  {
    name: "a conversation opening with its kept draft put back",
    path: "/channel/existing",
    draft: keptDraft("existing", DRAFT),
    before: async (page) => {
      // Straight away, while the conversation is still reading its history and joining its thread.
      await box(page).focus();
      await page.keyboard.press("End");
    },
    typed: ` ${SENTENCE}`,
    expected: `${DRAFT} ${SENTENCE}`,
  },
  {
    name: "a group while its Bot's answer streams in",
    path: "/group/existing-group",
    before: async (page) => {
      await page.getByText(EARLIER_ANSWER).first().waitFor();
      await sendAndWaitForStream(page);
    },
    expected: SENTENCE,
  },
  {
    name: "Home's box locked to a Bot",
    path: `/?bot=${BOT.id}`,
    before: async (page) => {
      await page.waitForFunction(() =>
        document.activeElement?.matches('[role="textbox"]'),
      );
    },
    expected: `@${BOT.name} ${SENTENCE}`,
  },
];

describe.skipIf(!asked)("Every key typed in the message box", () => {
  for (const engine of engines)
    for (const one of CASES)
      test(`${one.name}: lands where it was typed, in ${engine}`, async () => {
        reset();
        const page = await open(engine, one.path, one.draft);
        try {
          await one.before(page);
          await watchRedraws(page);
          await type(page, one.typed ?? SENTENCE);
          const slug = one.name.toLowerCase().replaceAll(/[^a-z]+/g, "-");
          await shoot(page, `composer-typed-${slug}-${engine}`);
          await expectTypedAsTyped(page, one.expected);
        } finally {
          streamsEnd = true;
          await page.close();
        }
      }, 90_000);
});

/**
 * A message written over several lines, with the pauses a person takes to think, on a quiet
 * screen: Atai's second report, "sometimes while you type, the cursor jumps up 1 line, which
 * garbles your writing... even while the bot is not running... usually in the middle of typing
 * when taking a second or so break", on OpenBot Desktop and his phone. A second's pause is when
 * the system offers its next word (Apple's inline predictions, a phone keyboard's suggestions),
 * and those keep their place against the text before the caret. So after every run of keys and
 * every pause: the words read as typed, the caret is after the last of them, the box was never
 * drawn again from outside, and nothing put the caret back by script. Only a line break, which
 * the box makes itself, places the caret.
 */
const PAUSE_MS = 1_200;
/** What is typed, a line at a time, with a pause after the runs marked `true`. */
const LINES: (readonly [string, boolean])[][] = [
  [
    ["Can you look over the plan for Friday", true],
    [" before the call", false],
  ],
  [
    ["Keep it short", true],
    [" and warm", true],
  ],
  [["Thanks", true]],
];

const PAUSED_CASES: { name: string; path: string; phone: boolean }[] = [
  {
    name: "a conversation, at a computer",
    path: "/channel/existing",
    phone: false,
  },
  {
    name: "a conversation, on a phone",
    path: "/channel/existing",
    phone: true,
  },
  { name: "Home, on a phone", path: "/", phone: true },
  {
    name: "a group, at a computer",
    path: "/group/existing-group",
    phone: false,
  },
];

describe.skipIf(!asked)(
  "A message written over several lines, with pauses",
  () => {
    for (const engine of engines)
      for (const one of PAUSED_CASES)
        test(`${one.name}: keeps every word where it was typed, in ${engine}`, async () => {
          reset();
          const page = await open(engine, one.path, undefined, one.phone);
          try {
            if (one.path !== "/")
              await page.getByText(EARLIER_ANSWER).first().waitFor();
            await still(page);
            await box(page).click();
            // On the phone the box is typed on a touch keyboard, where Return starts a new line.
            expect(
              await page.evaluate(
                () =>
                  matchMedia("(pointer: coarse)").matches &&
                  !matchMedia("(any-pointer: fine)").matches,
              ),
            ).toBe(one.phone);
            await watchRedraws(page);
            let typed = "";
            const check = async (when: string, placedBefore: number) => {
              const shown = await read(page);
              const words = typed.replaceAll("\n", "");
              expect({ when, text: shown.text, caret: shown.caret }).toEqual({
                when,
                text: words,
                caret: words.length,
              });
              expect({ when, wiped: shown.wiped }).toEqual({ when, wiped: [] });
              expect({ when, caretPlaced: shown.caretPlaced }).toEqual({
                when,
                caretPlaced: placedBefore,
              });
              return shown.caretPlaced;
            };
            let placed = 0;
            for (const [index, line] of LINES.entries()) {
              if (index > 0) {
                await page.keyboard.press(one.phone ? "Enter" : "Shift+Enter");
                typed += "\n";
                // The line break is the box's own, and it places the caret on the new line.
                placed = (await read(page)).caretPlaced;
              }
              for (const [words, pauseAfter] of line) {
                await page.keyboard.type(words, { delay: DELAY });
                typed += words;
                placed = await check(`after typing "${words}"`, placed);
                if (pauseAfter) {
                  await pause(PAUSE_MS);
                  placed = await check(
                    `after the pause after "${words}"`,
                    placed,
                  );
                }
              }
            }
            expect(
              await box(page).evaluate((element) =>
                (element as HTMLElement).innerText.trimEnd(),
              ),
            ).toBe(typed);
            const slug = one.name.toLowerCase().replaceAll(/[^a-z]+/g, "-");
            await shoot(page, `composer-paused-${slug}-${engine}`);
          } finally {
            streamsEnd = true;
            await page.close();
          }
        }, 90_000);
  },
);
