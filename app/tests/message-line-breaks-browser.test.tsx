import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { PREFERENCES_PATH, personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  CONVERSATIONS_PATH,
  ORGANIZATION_PATH,
  ROUTE_PATH,
} from "./conversations-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A message written on several lines keeps its line breaks, as it was written, in the message box,
 * in what is sent to the Bot, in the person's bubble in the transcript, and in that bubble again once
 * the conversation is read back from its history.
 *
 * FOUND IN THE LEARNING JOURNEY, 2026-12-11 (run 48930216438). A person's two-line message to a
 * stock AG-UI agent, `call how_do_i {…}` and `call copilotkit_load_skill {…}` on lines of their own,
 * showed in the transcript on one line, the second line's first word straight after the first
 * line's last character.
 *
 * The app's own screens (first-message-thinking.fixture.tsx: a conversation, a new conversation and
 * a group) in a real browser, against a server at the API's addresses and shapes that keeps what is
 * sent and reads it back. Each way a person or a program puts two lines in the box: Shift+Enter
 * between them, pasted as one piece of text, and set in one go (Playwright's `fill`, as the
 * journeys do and as a browser's own autofill or a dictation tool does).
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/message-line-breaks-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. OPENBOT_APP_THEME=dark draws
 * the screens dark. With OPENBOT_APP_SHOTS=<dir> each step is saved as
 * message-line-breaks-<case>-<step>-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const THEME: "light" | "dark" =
  process.env.OPENBOT_APP_THEME === "dark" ? "dark" : "light";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];
const WIDTHS = (process.env.OPENBOT_APP_WIDTHS ?? "1440")
  .split(",")
  .map(Number)
  .filter((width) => width > 0);

const APP = join(import.meta.dir, "..");
/** The journey's two lines, word for word: one long enough to wrap in a narrow window. */
const FIRST = 'call how_do_i {"task":"review the skills OpenBot learned"}';
const SECOND =
  'call copilotkit_load_skill {"skill_name":"summarize-weekly-vendor-payments"}';
const ANSWER = "Done: both called.";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: "stock-agent",
  name: "Stock agent",
  title: "",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  visibility: "private" as const,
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

type Said = { id: string; role: "user" | "assistant"; content: string };
type GroupLine = {
  id: string;
  role: "person" | "bot";
  personId: string | null;
  botId: string | null;
  text: string;
  status: string;
  createdAt: string;
};

/** What each conversation's thread holds, as the runtime keeps it, by thread. */
const threads = new Map<string, Said[]>();
/** Each group's lines, as the API keeps them. */
const groups = new Map<string, GroupLine[]>();
/** The person's words in each run's input, and each group message's text, as the server got them. */
let received: string[] = [];
let made = 0;

function reset() {
  threads.clear();
  groups.clear();
  received = [];
  threads.set("thread-existing", []);
  groups.set("existing-group", []);
}

function sse(events: Record<string, unknown>[]) {
  return new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function conversationBody(id: string) {
  const group = groups.has(id);
  return {
    id,
    name: group ? `${BOT.name}, ${OTHER_BOT.name}` : BOT.name,
    botIds: group ? [BOT.id, OTHER_BOT.id] : [BOT.id],
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: null,
  };
}

/** The text of a message's content, as AG-UI carries it: a string, or parts with text in them. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((part) =>
        part && typeof part === "object" && "text" in part
          ? String((part as { text: unknown }).text)
          : "",
      )
      .join("");
  return "";
}

async function answer(request: Request, path: string): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: {
        [BOT.id]: { description: "Fixture", capabilities: {} },
        [OTHER_BOT.id]: { description: "Fixture", capabilities: {} },
      },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (/\/agent\/[^/]+\/run$/.test(path)) {
    const body = (await request.json()) as {
      threadId: string;
      runId: string;
      messages: { id: string; role: string; content: unknown }[];
    };
    const kept = threads.get(body.threadId) ?? [];
    for (const message of body.messages)
      if (
        message.role === "user" &&
        !kept.some((one) => one.id === message.id)
      ) {
        received.push(textOf(message.content));
        kept.push({
          id: message.id,
          role: "user",
          content: textOf(message.content),
        });
      }
    const messageId = `${body.runId}-answer`;
    kept.push({ id: messageId, role: "assistant", content: ANSWER });
    threads.set(body.threadId, kept);
    return sse([
      { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
      { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId, delta: ANSWER },
      { type: "TEXT_MESSAGE_END", messageId },
      { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
    ]);
  }
  if (/\/agent\/[^/]+\/connect$/.test(path)) {
    const body = (await request.json()) as { threadId: string };
    return sse([
      { type: "RUN_STARTED", threadId: body.threadId, runId: "replay" },
      {
        type: "MESSAGES_SNAPSHOT",
        messages: threads.get(body.threadId) ?? [],
      },
      { type: "RUN_FINISHED", threadId: body.threadId, runId: "replay" },
    ]);
  }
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
    threads.set(`thread-${id}`, []);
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
            id: "avery",
            name: "Avery Lin",
            email: "avery.lin@northwind.example",
            creator: true,
          },
        ],
        nextCursor: null,
      });
    if (request.method === "POST") {
      const body = (await request.json()) as { id: string; text: string };
      received.push(body.text);
      const at = new Date().toISOString();
      lines.push({
        id: body.id,
        role: "person",
        personId: "avery",
        botId: null,
        text: body.text,
        status: "completed",
        createdAt: at,
      });
      lines.push({
        id: `${body.id}:${BOT.id}`,
        role: "bot",
        personId: "avery",
        botId: BOT.id,
        text: ANSWER,
        status: "completed",
        createdAt: at,
      });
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
    (threads.has(`thread-${conversation[1]}`) || groups.has(conversation[1]))
  )
    return json({ conversation: conversationBody(conversation[1]) });
  if (path === CONVERSATIONS_PATH)
    return json({
      conversations: [...threads.keys()].map((thread) => ({
        ...conversationBody(thread.slice("thread-".length)),
        summary: null,
        lastMessage: null,
        lastMessageBotId: null,
        createdAt: "2026-12-11T10:00:00.000Z",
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
  if (thread)
    return json({
      messages: threads.get(decodeURIComponent(thread[1])) ?? [],
    });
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
        id: "avery",
        name: "Avery Lin",
        email: "avery.lin@northwind.example",
        role: "admin",
      }),
      openbotVersion: "v1.2.17",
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
  for (const browser of browsers.values()) await browser.close();
  server?.stop(true);
}, BROWSER_TEARDOWN_MS);

const box = (page: Page) => page.getByRole("textbox", { name: "Message" });

/** How the two lines go into the box. */
type Entry = "shift-enter" | "paste" | "fill";

async function write(page: Page, entry: Entry) {
  const message = box(page);
  if (entry === "fill") {
    // The browser builds the second line as a block of its own: `first<div>second</div>`.
    await message.fill(`${FIRST}\n${SECOND}`);
    return;
  }
  await message.click();
  if (entry === "shift-enter") {
    await page.keyboard.type(FIRST);
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type(SECOND);
    return;
  }
  // A paste of plain text, as the browser hands it to the page.
  await message.evaluate((element, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, `${FIRST}\n${SECOND}`);
}

/**
 * The person's message holding both lines, as drawn: its rendered text line by line, its height and
 * its font size, and whether the second line's first character sits below the first line's last.
 */
async function bubble(page: Page) {
  const held = page
    .getByText(FIRST, { exact: false })
    .filter({ hasText: SECOND })
    .filter({ hasNotText: ANSWER })
    .last();
  await held.waitFor({ timeout: 20_000 });
  return held.evaluate(
    (element, [first, second]) => {
      // Where a character of the message's text is drawn, by its place in the whole text.
      const texts: Text[] = [];
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        texts.push(node as Text);
      const whole = texts.map((node) => node.data).join("");
      const top = (at: number) => {
        let left = at;
        for (const node of texts) {
          if (left < node.data.length) {
            const range = document.createRange();
            range.setStart(node, left);
            range.setEnd(node, left + 1);
            return range.getBoundingClientRect().top;
          }
          left -= node.data.length;
        }
        return Number.NaN;
      };
      const end = whole.indexOf(first) + first.length - 1;
      const start = whole.indexOf(second);
      return {
        lines: (element as HTMLElement).innerText
          .split("\n")
          .map((one) => one.trim())
          .filter(Boolean),
        height: element.getBoundingClientRect().height,
        fontSize: Number.parseFloat(getComputedStyle(element).fontSize),
        secondBelowFirst: start > end && top(start) > top(end),
      };
    },
    [FIRST, SECOND],
  );
}

async function shoot(page: Page, name: string, width: number) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await still(page);
  await page.screenshot({
    path: join(shots, `message-line-breaks-${name}-${THEME}-${width}.png`),
  });
}

/** Each line on its own: the second never straight after the first's last character. */
function expectOwnLines(shown: Awaited<ReturnType<typeof bubble>>) {
  // Its rendered text keeps the break: `innerText` follows the layout, so a break drawn as a space
  // or not drawn at all would read as one line here.
  expect(shown.lines).toEqual([FIRST, SECOND]);
  expect(shown.secondBelowFirst).toBe(true);
  // Two lines tall at the least: one line of text is about 1.2 font sizes high.
  expect(shown.height).toBeGreaterThan(shown.fontSize * 2);
}

type Case = { name: string; path: string; entry: Entry; group?: boolean };
const CASES: Case[] = [
  {
    name: "conversation-shift-enter",
    path: "/channel/existing",
    entry: "shift-enter",
  },
  { name: "conversation-paste", path: "/channel/existing", entry: "paste" },
  { name: "conversation-fill", path: "/channel/existing", entry: "fill" },
  {
    name: "new-conversation-fill",
    path: `/channel/new?agent=${BOT.id}`,
    entry: "fill",
  },
  {
    name: "group-shift-enter",
    path: "/group/existing-group",
    entry: "shift-enter",
    group: true,
  },
  {
    name: "group-fill",
    path: "/group/existing-group",
    entry: "fill",
    group: true,
  },
];

describe.skipIf(!asked)("a message written on several lines", () => {
  for (const engine of engines)
    for (const width of WIDTHS)
      for (const one of CASES)
        test(`${one.name}: keeps its line breaks, sent and read back, in ${engine} at ${width}px`, async () => {
          reset();
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: { width, height: 860 },
            colorScheme: THEME,
            reducedMotion: "reduce",
          });
          page.on("pageerror", (error) => console.error(error));
          const shot = `${one.name}-${engine}`;
          try {
            await page.goto(`http://127.0.0.1:${port}${one.path}`);
            await box(page).waitFor({ timeout: 20_000 });
            await still(page);
            await write(page, one.entry);
            const typed = (await box(page).innerText())
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean);
            // The caret after the last word, where the next one typed goes.
            const caretAtEnd = await box(page).evaluate((element) => {
              const selection = getSelection();
              if (!selection?.rangeCount) return false;
              const before = document.createRange();
              before.selectNodeContents(element);
              before.setEnd(
                selection.getRangeAt(0).endContainer,
                selection.getRangeAt(0).endOffset,
              );
              return (
                before.toString().length === (element.textContent ?? "").length
              );
            });
            await shoot(page, `${shot}-typed`, width);
            await page.getByRole("button", { name: "Send message" }).click();
            await page.getByText(ANSWER).first().waitFor({ timeout: 20_000 });
            const sent = await bubble(page);
            await shoot(page, `${shot}-sent`, width);
            // Read back from the conversation's history.
            await page.reload();
            await page.getByText(ANSWER).first().waitFor({ timeout: 20_000 });
            const reloaded = await bubble(page);
            await shoot(page, `${shot}-reloaded`, width);
            // Checked once every screen is drawn, so a broken one is still there to look at.
            // In the box, on two lines, before it went.
            expect(typed).toEqual([FIRST, SECOND]);
            expect(caretAtEnd).toBe(true);
            // What the Bot was sent: the two lines, the break between them kept.
            expect(received).toEqual([`${FIRST}\n${SECOND}`]);
            expectOwnLines(sent);
            expectOwnLines(reloaded);
          } finally {
            await page.close();
          }
        }, 120_000);
});
