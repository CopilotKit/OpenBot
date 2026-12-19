import { isPhoenixFrame } from "./phoenix-frame";
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { GENERATE_IMAGE_TOOL } from "@openbot/shared/generate-image";
import { SEND_FILE_TOOL } from "@openbot/shared/send-file";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A long conversation opens at its newest message, in a real browser.
 *
 * Seen in the signed 1.2.4 Windows Desktop upgrade test: a long conversation opened again showed
 * its history partway up, with the scroll-to-end button showing, and one press of it showed the
 * newest message. This opens a long conversation the ways a person does, with the real sidebar and
 * the real conversation, the app's own stylesheet from the first frame, and the history's pictures
 * arriving after the words as a hosted server's do:
 *
 * - loaded straight onto it, as a reload or OpenBot Desktop after an update does;
 * - opened from the sidebar, the first time in this page;
 * - loaded while the history read taken with the join is a moment behind, so the newest turn comes
 *   in after the conversation is drawn, with the replay or the read after it;
 * - gone back to after another conversation, when what it showed was kept and is drawn at once;
 * - gone back to after a turn was asked from a phone meanwhile, which the read brings in.
 *
 * The gateway replays the thread's runs as Intelligence does, past the join's deadline for a thread
 * this long. Each time, once the page is still, the view is at the end of the conversation, its
 * newest message is in view, and the scroll-to-end button is not offered.
 *
 * Before the fix the two cases where a turn arrives after the conversation is drawn failed: the
 * transcript took the person's message in it for one just sent, lifted it to the top of the view,
 * and left the answer below the fold (`useSentHere` in chat-transcript.tsx).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/conversation-reopen-end.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, as CI runs it. With
 * OPENBOT_APP_SHOTS=<dir> each landing is saved as conversation-reopen-end-<step>-<engine>.png.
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

/** How long a history read takes to answer, as a hosted read of a long thread does. */
const READ_MS = 600;
/** How long a picture takes to arrive after it is asked for: after the words, as on a real server. */
const PICTURE_MS = 900;

const LONG_THREAD = "long-thread";
const SHORT_THREAD = "short-thread";

/** The pictures in the long conversation, served as real PNGs of their own shape. */
const PICTURES = {
  chart: {
    id: "6c1a0f52-1d2e-4a7b-9c3d-1e2f3a4b5c6d",
    width: 1200,
    height: 800,
  },
  logo: {
    id: "7d2b1e63-2e3f-4b8c-8d4e-2f3a4b5c6d7e",
    width: 1024,
    height: 1024,
  },
  poster: {
    id: "8e3c2f74-3f4a-4c9d-9e5f-3a4b5c6d7e8f",
    width: 1024,
    height: 1536,
  },
} as const;
type Picture = keyof typeof PICTURES;

/** The newest thing said in the long conversation: under a tall picture that arrives late. */
const NEWEST = "That's the poster for Friday's offsite, ready to print.";

const picture = (key: Picture) => {
  const { id, width, height } = PICTURES[key];
  return {
    attachmentId: id,
    name: `${key}.png`,
    mimeType: "image/png",
    sizeBytes: 180_000,
    url: `/api/attachments/${id}`,
    width,
    height,
  };
};

/** One turn of the long conversation: what the person asked, and what came back. */
function turn(index: number): unknown[] {
  const n = index + 1;
  const asked = {
    id: `u${n}`,
    role: "user",
    content: `Question ${n}: how is workstream ${n} going this quarter?`,
  };
  const said = (content: string) => ({
    id: `a${n}`,
    role: "assistant",
    content,
  });
  const call = (
    name: string,
    args: unknown,
    answer: unknown,
    words: string,
  ) => [
    {
      id: `c${n}`,
      role: "assistant",
      content: null,
      toolCalls: [{ id: `call_${n}`, name, args }],
    },
    {
      id: `r${n}`,
      role: "tool",
      toolCallId: `call_${n}`,
      content: JSON.stringify(answer),
    },
    said(words),
  ];
  switch (index % 6) {
    case 0:
      return [
        asked,
        said(
          Array.from(
            { length: 3 },
            (_, paragraph) =>
              `Workstream ${n}, part ${paragraph + 1}: the team closed the open reviews, moved two deals into next quarter and wrote up what changed since the last check-in, so the forecast reads the same in every region.`,
          ).join("\n\n"),
        ),
      ];
    case 1:
      return [
        asked,
        said(
          `Here are the numbers for workstream ${n}:\n\n| Region | Target | Actual | Change |\n| --- | --- | --- | --- |\n${[
            "North",
            "South",
            "East",
            "West",
            "Central",
            "Online",
          ]
            .map(
              (region, row) =>
                `| ${region} | ${100 + row * 10} | ${95 + row * 12} | ${row % 2 ? "+" : "-"}${row + 1}% |`,
            )
            .join("\n")}`,
        ),
      ];
    case 2:
      return [
        asked,
        said(
          `The script that builds workstream ${n}'s report:\n\n\`\`\`ts\n${Array.from(
            { length: 14 },
            (_, line) =>
              `const step${line} = await load("workstream-${n}", { page: ${line} });`,
          ).join("\n")}\n\`\`\``,
        ),
      ];
    case 3:
      return [
        asked,
        ...call(
          GENERATE_IMAGE_TOOL,
          { prompt: `A logo for workstream ${n}` },
          {
            ok: true,
            image: picture("logo"),
            model: {
              id: "gpt-image-2",
              label: "GPT Image 2",
              vendor: "openai",
            },
            prompt: `A logo for workstream ${n}`,
          },
          `Here's a logo for workstream ${n}.`,
        ),
      ];
    case 4:
      return [
        asked,
        ...call(
          SEND_FILE_TOOL,
          { path: `charts/workstream-${n}.png` },
          {
            ok: true,
            file: {
              attachmentId: PICTURES.chart.id,
              name: `workstream-${n}.png`,
              mimeType: "image/png",
              sizeBytes: 180_000,
              url: `/api/attachments/${PICTURES.chart.id}`,
            },
          },
          `Here's workstream ${n}'s chart.`,
        ),
      ];
    default:
      return [
        asked,
        said(
          Array.from(
            { length: 10 },
            (_, item) =>
              `${item + 1}. **Step ${item + 1}.** Go through workstream ${n}'s forecast line by line.`,
          ).join("\n"),
        ),
      ];
  }
}

/** The long conversation as the store holds it: many turns, the newest a tall picture and words. */
const LONG_STORED: unknown[] = [
  ...Array.from({ length: 36 }, (_, index) => turn(index)).flat(),
  { id: "u-last", role: "user", content: "And a tall poster for the offsite?" },
  {
    id: "c-last",
    role: "assistant",
    content: null,
    toolCalls: [
      {
        id: "call_last",
        name: GENERATE_IMAGE_TOOL,
        args: { prompt: "A tall poster for the offsite", aspect: "portrait" },
      },
    ],
  },
  {
    id: "r-last",
    role: "tool",
    toolCallId: "call_last",
    content: JSON.stringify({
      ok: true,
      image: picture("poster"),
      model: { id: "gpt-image-2", label: "GPT Image 2", vendor: "openai" },
      prompt: "A tall poster for the offsite",
    }),
  },
  { id: "a-last", role: "assistant", content: NEWEST },
];

const BRIEF_THREAD = "brief-thread";

/** The brief: an answer far taller than the view, which the person may not have read yet. */
const BRIEF_ANSWER = "brief-answer";
const BRIEF_STORED: unknown[] = [
  { id: "brief-asked-1", role: "user", content: "Anything I should know?" },
  { id: "brief-said-1", role: "assistant", content: "All quiet so far." },
  { id: "brief-asked-2", role: "user", content: "What needs me today?" },
  {
    id: BRIEF_ANSWER,
    role: "assistant",
    content: [
      "Here is your morning brief.",
      ...Array.from(
        { length: 14 },
        (_, index) =>
          `**${index + 1}. Item ${index + 1}.** The team moved the review to Thursday, two people are waiting on your answer about the budget, and the draft for the customer call is ready for you to read before noon so it can go out today.`,
      ),
      "That is everything for this morning.",
    ].join("\n\n"),
  },
];

/** What the brief's conversation does: see the tests that open it. */
const brief = { unread: false, lagOnce: false, live: false };

const REPLIES_THREAD = "replies-thread";

/** A tall reply from the Inbox Bot: a line saying what it found, then each thing. */
function inboxReply(found: string, count: number): string {
  return [
    found,
    ...Array.from(
      { length: count },
      (_, index) =>
        `**${index + 1}. Item ${index + 1}.** Someone is waiting on your answer about the budget, the review moved to Thursday, and a draft reply is ready for you to read and send before noon.`,
    ),
  ].join("\n\n");
}

/** The reply the person last had on screen: what the list's `lastReadMessageId` names. */
const REPLIES_READ = "replies-brief";
/** The Bot's three replies since, each taller than the view at 480px. */
const REPLIES_UNREAD = ["replies-1", "replies-2", "replies-3"] as const;
const REPLIES_NEWEST = REPLIES_UNREAD[2];

/**
 * One Bot, one person. The person asked something and read the long answer and the morning brief
 * that followed; then the Bot spoke three times on its own (its looks, nobody typing), each reply
 * taller than the view, and the person hasn't been back since. As the Chief of Staff's chat is.
 */
const REPLIES_STORED: unknown[] = [
  {
    id: "replies-asked",
    role: "user",
    content: "Walk me through what needs me today.",
  },
  {
    id: "replies-answer",
    role: "assistant",
    content: inboxReply("Here's everything that needs you today.", 10),
  },
  {
    id: REPLIES_READ,
    role: "assistant",
    content: inboxReply("Here's your morning brief.", 4),
  },
  {
    id: REPLIES_UNREAD[0],
    role: "assistant",
    content: inboxReply("I found 2 things that need you.", 8),
  },
  {
    id: REPLIES_UNREAD[1],
    role: "assistant",
    content: inboxReply("I found 4 things that need you.", 8),
  },
  {
    id: REPLIES_UNREAD[2],
    role: "assistant",
    content: inboxReply("I found 3 more things that need you.", 8),
  },
];

/** What the replies conversation's list row says: see `REPLIES_LIST` in the fixture. */
const replies: { list: "marker" | "older-server" | "read" } = {
  list: "read",
};

/** Every mark-read the page sent, with the body it sent: where it said the person read to. */
const marks: { path: string; body: unknown }[] = [];

const SHORT_STORED: unknown[] = [
  { id: "notes-asked", role: "user", content: "Notes from the meeting?" },
  {
    id: "notes-answer",
    role: "assistant",
    content: "Here are the notes from today.",
  },
];

/** The newest thing said in the turn asked from a phone while the person was away. */
const PHONE_NEWEST = "Here's the square badge you asked for from your phone.";

/** A turn the person asked from their phone while this conversation was closed on the computer. */
const PHONE_TURN: unknown[] = [
  {
    id: "u-phone",
    role: "user",
    content: "From my phone: a square badge for the offsite too?",
  },
  {
    id: "c-phone",
    role: "assistant",
    content: null,
    toolCalls: [
      {
        id: "call_phone",
        name: GENERATE_IMAGE_TOOL,
        args: { prompt: "A square badge for the offsite" },
      },
    ],
  },
  {
    id: "r-phone",
    role: "tool",
    toolCallId: "call_phone",
    content: JSON.stringify({
      ok: true,
      image: picture("logo"),
      model: { id: "gpt-image-2", label: "GPT Image 2", vendor: "openai" },
      prompt: "A square badge for the offsite",
    }),
  },
  { id: "a-phone", role: "assistant", content: PHONE_NEWEST },
];

/**
 * What the long thread holds now. `phone`: the turn asked from a phone has been added. `lagOnce`:
 * the next read of it is a moment behind, without its newest turn, as a read taken just before a
 * turn ended is; reads after it are not.
 */
const longThread = { phone: false, lagOnce: false };

function storedMessages(threadId: string): unknown[] {
  if (threadId === BRIEF_THREAD) return BRIEF_STORED;
  if (threadId === REPLIES_THREAD) return REPLIES_STORED;
  if (threadId !== LONG_THREAD) return SHORT_STORED;
  return longThread.phone ? [...LONG_STORED, ...PHONE_TURN] : LONG_STORED;
}

/** What a read of a thread is answered with now: see `longThread.lagOnce` and `brief.lagOnce`. */
function readMessages(threadId: string): { id: string; role: string }[] {
  const messages = storedMessages(threadId) as { id: string; role: string }[];
  // An answer still being written is not stored yet: the join streams it.
  if (threadId === BRIEF_THREAD && brief.live)
    return messages.filter((message) => message.id !== BRIEF_ANSWER);
  const lags =
    threadId === LONG_THREAD
      ? longThread
      : threadId === BRIEF_THREAD
        ? brief
        : null;
  if (lags === null || !lags.lagOnce) return messages;
  lags.lagOnce = false;
  return messages.slice(
    0,
    messages.findLastIndex((message) => message.role === "user"),
  );
}

/** A thread's stored messages as a read of them answers, `after` a message or whole. */
function threadBody(threadId: string, after: string | null) {
  const messages = readMessages(threadId);
  if (after === null) return { messages };
  const at = messages.findIndex((message) => message.id === after);
  return at >= 0
    ? {
        messages: messages.slice(at + 1),
        after: { messageId: after, found: true },
      }
    : { messages, after: { messageId: after, found: false } };
}

/** How long the gateway takes over each run it replays: a long thread replays past the deadline. */
const REPLAY_RUN_MS = 60;

type Stored = {
  id: string;
  role: string;
  content: string | null;
  toolCallId?: string;
  toolCalls?: { id: string; name: string; args: unknown }[];
};

/**
 * What the gateway sends a browser that has joined a thread, as Intelligence does: every run the
 * thread holds, replayed as its AG-UI events (the person's message in the run's input), then
 * `replay_complete` and `stream_idle`. A run at a time, as a hosted gateway streams a long thread.
 */
async function replay(
  threadId: string,
  send: (name: string, payload: unknown) => void,
) {
  let seq = 0;
  const event = (runId: string, fields: Record<string, unknown>) => {
    seq += 1;
    return {
      ...fields,
      threadId,
      runId,
      run_id: runId,
      metadata: { cpki_event_id: `${threadId}-${seq}`, cpki_event_seq: seq },
    };
  };
  const runs: Stored[][] = [];
  for (const message of storedMessages(threadId) as Stored[]) {
    if (message.role === "user") runs.push([message]);
    else runs.at(-1)?.push(message);
  }
  for (const [index, [asked, ...rest]] of runs.entries()) {
    if (!asked) continue;
    const runId = `${threadId}-run-${index}`;
    send(
      "ag_ui_event",
      event(runId, {
        type: "RUN_STARTED",
        input: {
          threadId,
          runId,
          messages: [{ id: asked.id, role: "user", content: asked.content }],
          tools: [],
          context: [],
          state: {},
        },
      }),
    );
    for (const message of rest) {
      if (message.role === "tool") {
        send(
          "ag_ui_event",
          event(runId, {
            type: "TOOL_CALL_RESULT",
            messageId: message.id,
            toolCallId: message.toolCallId,
            content: message.content,
            role: "tool",
          }),
        );
        continue;
      }
      for (const call of message.toolCalls ?? []) {
        send(
          "ag_ui_event",
          event(runId, {
            type: "TOOL_CALL_START",
            toolCallId: call.id,
            toolCallName: call.name,
            parentMessageId: message.id,
          }),
        );
        send(
          "ag_ui_event",
          event(runId, {
            type: "TOOL_CALL_ARGS",
            toolCallId: call.id,
            delta: JSON.stringify(call.args),
          }),
        );
        send(
          "ag_ui_event",
          event(runId, { type: "TOOL_CALL_END", toolCallId: call.id }),
        );
      }
      if (message.content) {
        send(
          "ag_ui_event",
          event(runId, {
            type: "TEXT_MESSAGE_START",
            messageId: message.id,
            role: "assistant",
          }),
        );
        await sayWords(message, threadId, (delta) =>
          send(
            "ag_ui_event",
            event(runId, {
              type: "TEXT_MESSAGE_CONTENT",
              messageId: message.id,
              delta,
            }),
          ),
        );
        send(
          "ag_ui_event",
          event(runId, { type: "TEXT_MESSAGE_END", messageId: message.id }),
        );
      }
    }
    send("ag_ui_event", event(runId, { type: "RUN_FINISHED" }));
    await sleep(REPLAY_RUN_MS);
  }
  send("replay_complete", { latestEventId: `${threadId}-${seq}` });
  send("stream_idle", { latestEventId: `${threadId}-${seq}` });
}

/**
 * How long between the pieces of an answer still being written as the conversation opens: inside
 * the join's own deadline (`JOIN_DEADLINE_MS` in channel-chat.tsx), so the join streams it all.
 */
const LIVE_PART_MS = 50;

/**
 * An answer's words as the gateway streams them: whole, or, for the brief still being written as
 * the conversation opens (`brief.live`), a paragraph at a time.
 */
async function sayWords(
  message: Stored,
  threadId: string,
  say: (delta: string) => void,
) {
  if (!message.content) return;
  if (!(threadId === BRIEF_THREAD && brief.live && message.id === BRIEF_ANSWER))
    return say(message.content);
  for (const part of message.content.split(/(?<=\n\n)/)) {
    say(part);
    await sleep(LIVE_PART_MS);
  }
}

const BOT = {
  ...getGetBotResponseMock().bot,
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
  hidden: false,
  builtIn: true,
  runsOnOpenBotModel: true,
  endpoint: null,
  framework: "OpenBot",
};
const BOTS = [
  { ...BOT, id: "plan-bot", name: "Plan Bot" },
  { ...BOT, id: "notes-bot", name: "Notes Bot" },
  { ...BOT, id: "brief-bot", name: "Brief Bot" },
  { ...BOT, id: "inbox-bot", name: "Inbox Bot" },
];

const threadOfBot = (botId: string) =>
  botId === "plan-bot"
    ? LONG_THREAD
    : botId === "brief-bot"
      ? BRIEF_THREAD
      : botId === "inbox-bot"
        ? REPLIES_THREAD
        : SHORT_THREAD;
const threadOfConversation = (conversationId: string) =>
  conversationId === "long-conversation"
    ? LONG_THREAD
    : conversationId === "brief-conversation"
      ? BRIEF_THREAD
      : conversationId === "replies-conversation"
        ? REPLIES_THREAD
        : SHORT_THREAD;

let port = 0;
let server: ReturnType<typeof Bun.serve> | undefined;

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/** What the server answers: a status and a body, or nothing for an address it does not have. */
function answer(
  path: string,
  method: string,
): { status?: number; json?: unknown } | undefined {
  if (path === "/api/copilotkit/info")
    return {
      json: {
        version: "fixture",
        agents: Object.fromEntries(
          BOTS.map((bot) => [
            bot.id,
            { description: "Fixture", capabilities: {} },
          ]),
        ),
        mode: "intelligence",
        intelligence: { wsUrl: `ws://127.0.0.1:${port}/client` },
        telemetryDisabled: true,
      },
    };
  const connect = path.match(/\/agent\/([^/]+)\/connect$/);
  if (connect) {
    const threadId = threadOfBot(connect[1] ?? "");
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
    const threadId = threadOfConversation(joinToken[1] ?? "");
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
  if (bot)
    return { json: { bot: BOTS.find((one) => one.id === bot[1]) ?? BOT } };
  if (path === `${ORGANIZATION}/bots`)
    return { json: { bots: BOTS, nextCursor: null } };
  if (/\/bots\/[^/]+\/grants$/.test(path)) return { json: botGrantsBody() };
  if (/\/bots\/[^/]+\/components$/.test(path))
    return { json: { components: [], nextCursor: null } };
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
        openbotVersion: "v1.2.4",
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
  if (/\/conversations\/[^/]+\/(activity|signal-busy|mark-read)$/.test(path))
    return { status: 204 };
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return { json: { sessions: [], nextCursor: null } };
  if (method === "HEAD") return { status: 404 };
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "conversation-reopen-end.fixture.tsx")],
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
  const dir = packageDir(name ?? id);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice((name ?? id).length)}`;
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

/*
 * The pictures, as real PNGs: each drawn by the browser at its own size and saved as a screenshot,
 * so a card loads, measures and lays out a real image of that shape.
 */
const ART: Record<Picture, string> = {
  chart: `<div style="position:absolute;inset:0;background:#fff;font:600 28px system-ui;color:#222;padding:48px">Workstream
    <div style="position:absolute;left:80px;right:60px;bottom:80px;top:150px;display:flex;align-items:flex-end;gap:60px;border-bottom:3px solid #bbb">
    <div style="flex:1;height:55%;background:#6366f1;border-radius:8px 8px 0 0"></div>
    <div style="flex:1;height:72%;background:#6366f1;border-radius:8px 8px 0 0"></div>
    <div style="flex:1;height:90%;background:#6366f1;border-radius:8px 8px 0 0"></div></div></div>`,
  logo: `<div style="position:absolute;inset:0;background:linear-gradient(#0f4c4c,#2f8f86 55%,#f3e6c8 55%)"></div>
    <div style="position:absolute;left:50%;top:43%;width:46%;aspect-ratio:1;transform:translate(-50%,-50%);border-radius:50%;background:#f6d58a"></div>`,
  poster: `<div style="position:absolute;inset:0;background:linear-gradient(#123f45,#2f8f86 58%,#f3e6c8 58%)"></div>
    <div style="position:absolute;left:0;right:0;top:6%;text-align:center;font:700 14vw Georgia,serif;color:#f3e6c8">OFFSITE</div>`,
};
const pngs = new Map<string, Uint8Array<ArrayBuffer>>();

const browsers = new Map<string, Browser>();
let script: string;
/** The app's stylesheet for every class the conversations draw, served in the page from the start. */
let css = "";

/** The theme the next page opens in. */
let theme: "light" | "dark" = "light";

function html(): string {
  return `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div><script>window.newest = ${JSON.stringify(NEWEST)}; window.briefUnread = ${brief.unread}; window.repliesList = ${JSON.stringify(replies.list)}; window.repliesRead = ${JSON.stringify(REPLIES_READ)}; window.repliesNewest = ${JSON.stringify(REPLIES_NEWEST)};</script><script type="module" src="/conversation.js"></script></body></html>`;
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
  // A stored picture, as the server serves an attachment, and after the words have arrived.
  const attachment = path.match(/\/attachments\/([^/]+)$/);
  const png = attachment ? pngs.get(attachment[1] ?? "") : undefined;
  if (png) {
    await sleep(PICTURE_MS);
    return new Response(request.method === "HEAD" ? null : png, {
      headers: { "content-type": "image/png" },
    });
  }
  if (path.startsWith("/api/")) {
    if (path.endsWith("/mark-read") && request.method === "POST") {
      const text = await request.text();
      marks.push({ path, body: text === "" ? undefined : JSON.parse(text) });
    }
    const thread = path.match(/\/threads\/([^/]+)\/messages$/);
    if (thread) {
      const threadId = decodeURIComponent(thread[1] ?? "");
      await sleep(READ_MS);
      return Response.json(threadBody(threadId, url.searchParams.get("after")));
    }
    const said = answer(path, request.method);
    if (!said) return Response.json({ detail: "Not found." }, { status: 404 });
    return said.json === undefined
      ? new Response(null, { status: said.status ?? 200 })
      : Response.json(said.json, { status: said.status ?? 200 });
  }
  return new Response(html(), { headers: { "content-type": "text/html" } });
}

/** Every class the page has drawn since it opened, gathered as it draws. */
const GATHER_CLASSES = () => {
  const seen = new Set<string>();
  (window as { classesSeen?: Set<string> }).classesSeen = seen;
  const gather = (root: ParentNode) => {
    for (const element of root.querySelectorAll("[class]"))
      for (const name of element.classList) seen.add(name);
  };
  new MutationObserver(() => gather(document)).observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class"],
  });
};

beforeAll(async () => {
  if (!asked) return;
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, bun) {
      const url = new URL(request.url);
      if (request.headers.get("upgrade") === "websocket")
        return bun.upgrade(request, { data: {} })
          ? undefined
          : new Response("upgrade failed", { status: 400 });
      return reply(request, url);
    },
    websocket: {
      message(socket, message) {
        if (!isPhoenixFrame(message)) return;
        const [joinRef, ref, topic, name] = JSON.parse(String(message)) as [
          string | null,
          string | null,
          string,
          string,
        ];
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
        void replay(topic.replace(/^thread:/, ""), (event, payload) => {
          if (socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, topic, event, payload]));
        });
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
  const painter = browsers.values().next().value as Browser;
  for (const [key, shape] of Object.entries(PICTURES)) {
    const page = await painter.newPage({
      viewport: { width: shape.width, height: shape.height },
    });
    await page.setContent(
      `<body style="margin:0;position:relative;width:100vw;height:100vh;overflow:hidden">${ART[key as Picture]}</body>`,
    );
    pngs.set(shape.id, new Uint8Array(await page.screenshot({ type: "png" })));
    await page.close();
  }
  /*
   * A first pass through both conversations, unstyled, to know which classes the stylesheet needs:
   * then every page the tests open is styled from its first frame, as the app is.
   */
  const page = await painter.newPage({
    viewport: { width: 1280, height: 800 },
  });
  try {
    await page.addInitScript(GATHER_CLASSES);
    await page.goto(`${origin()}/channel/long-conversation`);
    await page.getByText(NEWEST).waitFor({ timeout: 20_000 });
    await switchTo(page, "Meeting notes");
    await page
      .getByText("Here are the notes from today.")
      .waitFor({ timeout: 20_000 });
    await switchTo(page, "Quarter review");
    await page.getByText(NEWEST).waitFor({ timeout: 20_000 });
    await switchTo(page, "Morning brief");
    await page
      .locator(`[data-message-id="${BRIEF_ANSWER}"]`)
      .waitFor({ timeout: 20_000 });
    await switchTo(page, "Quarter review");
    await page.getByText(NEWEST).waitFor({ timeout: 20_000 });
    await sleep(PICTURE_MS * 2);
    const classes = await page.evaluate(() => [
      ...((window as { classesSeen?: Set<string> }).classesSeen ?? []),
    ]);
    css = await stylesheet(classes);
  } finally {
    await page.close();
  }
}, 180_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  server?.stop(true);
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
  conversation: string,
  viewport = { width: 1280, height: 800 },
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({ viewport, colorScheme: theme });
  // Closed when the test ends, however it ends: a wait that never ends never reaches its `finally`.
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript(TIMELINE);
  await page.goto(`${origin()}/channel/${conversation}`);
  return page;
}

/**
 * What the conversation's view did, kept in the page for a landing that misses the end to print
 * (`expectAtTheEnd`): every frame its position, its height or the scroll-to-end button changed, each
 * scroll, each picture that loaded, and any input. A miss on CI is read from that, not guessed at.
 */
const TIMELINE = `(() => {
  const tl = []; window.__tl = tl;
  const view = () => document.querySelector("[data-slot=message-scroller-viewport]");
  const push = (kind) => { const v = view(); if (!v || tl.length > 600) return;
    const b = document.querySelector("[data-slot=message-scroller-button]");
    tl.push([kind, Math.round(performance.now()), Math.round(v.scrollTop), v.scrollHeight, v.clientHeight, b ? b.getAttribute("data-active") : "-"]); };
  document.addEventListener("scroll", (e) => { if (e.target === view()) push("scroll"); }, true);
  document.addEventListener("load", (e) => { if (e.target instanceof HTMLImageElement) push("img"); }, true);
  for (const k of ["wheel", "touchmove", "keydown"]) document.addEventListener(k, () => push(k), true);
  let last = "";
  const frame = () => { const v = view(); if (v) { const b = document.querySelector("[data-slot=message-scroller-button]");
      const now = [Math.round(v.scrollTop), v.scrollHeight, v.clientHeight, b ? b.getAttribute("data-active") : "-"].join(",");
      if (now !== last) { last = now; push("frame"); } }
    requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
})();`;

/** Switch to a conversation with the sidebar, as a person does. */
async function switchTo(page: Page, summary: string) {
  await page
    .getByRole("link", { name: new RegExp(summary) })
    .first()
    .click();
}

/** Where the conversation's view is, and what it offers. */
type Place = {
  /** How far the view is from the end of the conversation, in pixels. */
  fromEnd: number;
  /** Whether the scroll-to-end button is offered. */
  button: boolean;
  /** Whether the newest message's last line is inside the view. */
  newestInView: boolean;
};

/**
 * Where the view comes to rest: the same for half a second. The scroller follows a change a frame
 * after it lands, so one reading can fall between the two.
 */
async function restingPlace(page: Page): Promise<Place> {
  let last = "";
  let same = 0;
  return waitUntil(
    async () => {
      const place = rounded(await placeOf(page));
      const now = JSON.stringify(place);
      same = now === last ? same + 1 : 0;
      last = now;
      return same >= 5 && place;
    },
    () => `the view to hold still for half a second (last at ${last})`,
    { every: 100 },
  );
}

/** The view at rest at the end of the conversation, photographed at rest as `step` (see `shoot`). */
async function expectAtTheEnd(page: Page, step: string) {
  const place = await restingPlace(page);
  await shoot(page, step);
  // [what, ms, scrollTop, scrollHeight, clientHeight, button active], oldest first.
  if (JSON.stringify(place) !== JSON.stringify(AT_THE_END))
    console.error(
      `The view's timeline, ${step}: ${JSON.stringify(place)} ${JSON.stringify(await page.evaluate(() => (window as unknown as { __tl: unknown }).__tl))}`,
    );
  expect(place).toEqual(AT_THE_END);
}

/** The words the long conversation ends on now: see `longThread`. */
const newest = () => (longThread.phone ? PHONE_NEWEST : NEWEST);

function placeOf(page: Page): Promise<Place> {
  return page.evaluate((words) => {
    const view = document.querySelector<HTMLElement>(
      "[data-slot=message-scroller-viewport]",
    );
    if (!view)
      return { fromEnd: Number.NaN, button: false, newestInView: false };
    const button = document.querySelector(
      "[data-slot=message-scroller-button]",
    );
    const rows = [...view.querySelectorAll<HTMLElement>("[data-message-id]")];
    const last = rows.findLast((row) => row.textContent?.includes(words));
    const box = last?.getBoundingClientRect();
    const frame = view.getBoundingClientRect();
    return {
      fromEnd: view.scrollHeight - view.scrollTop - view.clientHeight,
      button: button?.getAttribute("data-active") === "true",
      newestInView:
        box !== undefined &&
        box.bottom <= frame.bottom + 1 &&
        box.top >= frame.top - 1,
    };
  }, newest());
}

/** Until the newest words are drawn, every picture has loaded, and the page holds still. */
async function settled(page: Page) {
  await page.getByText(newest()).waitFor({ timeout: 20_000 });
  await page.waitForFunction(
    () => {
      const images = [
        ...document.querySelectorAll<HTMLImageElement>(
          "[data-slot=message-scroller-viewport] img",
        ),
      ];
      return (
        images.length > 0 &&
        images.every((image) => image.complete && image.naturalWidth > 0)
      );
    },
    undefined,
    { timeout: 20_000 },
  );
  await still(page);
}

async function shoot(page: Page, step: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `conversation-reopen-end-${step}.png`),
  });
}

/** At the end: the newest message in view and no button to get there. */
const AT_THE_END: Place = { fromEnd: 0, button: false, newestInView: true };
/** Within the scroller's own edge (8px) of the end counts as at it. */
function rounded(place: Place): Place {
  return { ...place, fromEnd: place.fromEnd <= 8 ? 0 : place.fromEnd };
}

/** Away to the short conversation and back to the long one, with the sidebar. */
async function awayAndBack(page: Page) {
  await switchTo(page, "Meeting notes");
  await page
    .getByText("Here are the notes from today.")
    .waitFor({ timeout: 20_000 });
  await switchTo(page, "Quarter review");
}

describe.skipIf(!asked)("a long conversation opened again", () => {
  for (const engine of engines) {
    test(`loaded straight onto it, as after a reload or an update, lands at the newest message, in ${engine}`, async () => {
      longThread.phone = false;
      longThread.lagOnce = false;
      const page = await open(engine, "long-conversation");
      try {
        await settled(page);
        await expectAtTheEnd(page, `loaded-${engine}`);
      } finally {
        await page.close();
      }
    }, 60_000);

    /*
     * Seen in CI, once in about fifty loads in WebKit: the join's replay drew the conversation's rows
     * again, and for a moment it was laid out over a thousand pixels shorter. The browser pulled the
     * view up to fit, with nobody scrolling, and the scroller took that for the person scrolling up:
     * it let go of the end, and as the rows came back below it the view stayed where it was, partway
     * up, with the scroll-to-end button showing. Here the moment is made on purpose, the same way:
     * the newest rows laid out away, the layout read (which is when the browser pulls the view up),
     * and the rows back, all before the scroll is handled.
     */
    test(`laid out shorter for a moment with nobody scrolling, as when a replay draws its rows again, stays at the newest message, in ${engine}`, async () => {
      longThread.phone = false;
      longThread.lagOnce = false;
      const page = await open(engine, "long-conversation");
      try {
        await settled(page);
        await expectAtTheEnd(page, `before-shorter-${engine}`);
        const pulledUp = await page.evaluate(() => {
          const view = document.querySelector<HTMLElement>(
            "[data-slot=message-scroller-viewport]",
          );
          if (!view) throw new Error("no conversation view");
          const before = view.scrollTop;
          const rows = [
            ...view.querySelectorAll<HTMLElement>("[data-message-id]"),
          ].slice(-12);
          for (const row of rows) row.style.display = "none";
          // Laid out shorter: reading the layout is when the browser pulls the view up to fit.
          const pulled = before - view.scrollTop;
          for (const row of rows) row.style.display = "";
          return pulled;
        });
        // The moment really did pull the view up, or this would prove nothing.
        expect(pulledUp).toBeGreaterThan(600);
        await still(page);
        await expectAtTheEnd(page, `after-shorter-${engine}`);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`opened from the sidebar, the first time in this page, lands at the newest message, in ${engine}`, async () => {
      longThread.phone = false;
      longThread.lagOnce = false;
      const page = await open(engine, "short-conversation");
      try {
        await page
          .getByText("Here are the notes from today.")
          .waitFor({ timeout: 20_000 });
        await switchTo(page, "Quarter review");
        await settled(page);
        await expectAtTheEnd(page, `first-open-${engine}`);
      } finally {
        await page.close();
      }
    }, 60_000);

    /*
     * THE BUG. The history read taken with the join is a moment behind: the turn that ended just
     * before the conversation opened isn't in it. The conversation is drawn from that read, at its
     * end, and the newest turn comes in a moment later, with the join's replay or the read after it.
     * The transcript took the person's message arriving in it for one they had just sent, lifted it
     * to the top of the view, and left the Bot's answer under it below the fold.
     */
    test(`loaded straight onto it while its history read is a moment behind, lands at the newest message, in ${engine}`, async () => {
      longThread.phone = false;
      longThread.lagOnce = true;
      const page = await open(engine, "long-conversation");
      try {
        await settled(page);
        await expectAtTheEnd(page, `loaded-read-behind-${engine}`);
      } finally {
        longThread.lagOnce = false;
        await page.close();
      }
    }, 60_000);

    test(`gone back to after another conversation lands at the newest message, in ${engine}`, async () => {
      longThread.phone = false;
      longThread.lagOnce = false;
      const page = await open(engine, "long-conversation");
      try {
        await settled(page);
        await expectAtTheEnd(page, `before-back-${engine}`);
        // What was kept is drawn at once, and the read follows.
        await awayAndBack(page);
        await settled(page);
        await sleep(READ_MS * 2);
        await still(page);
        await expectAtTheEnd(page, `back-${engine}`);
      } finally {
        await page.close();
      }
    }, 60_000);

    /*
     * The same, going back: what was kept is drawn at once, at its end, and the read brings the turn
     * the person asked from their phone meanwhile, which must not be lifted as if just sent here.
     */
    test(`gone back to after a turn was added from a phone lands at the newest message, in ${engine}`, async () => {
      longThread.phone = false;
      longThread.lagOnce = false;
      const page = await open(engine, "long-conversation");
      try {
        await settled(page);
        await expectAtTheEnd(page, `before-phone-turn-${engine}`);
        await switchTo(page, "Meeting notes");
        await page
          .getByText("Here are the notes from today.")
          .waitFor({ timeout: 20_000 });
        longThread.phone = true;
        await switchTo(page, "Quarter review");
        await settled(page);
        await sleep(READ_MS * 2);
        await still(page);
        await expectAtTheEnd(page, `back-phone-turn-${engine}`);
      } finally {
        longThread.phone = false;
        await page.close();
      }
    }, 60_000);
  }
});

/** Where the brief's answer starts below the top of the view, and what the view offers. */
type AnswerPlace = {
  /** The answer's first line, below the top of the view: negative when it is above it. */
  top: number;
  /** The view's own height, so `top` can be read against it. */
  height: number;
  /** Whether the scroll-to-end button is offered. */
  button: boolean;
  /** How far the view is from the end of the conversation. */
  fromEnd: number;
};

function answerPlace(page: Page, id = BRIEF_ANSWER): Promise<AnswerPlace> {
  return page.evaluate((wanted) => {
    const view = document.querySelector<HTMLElement>(
      "[data-slot=message-scroller-viewport]",
    );
    const row = view?.querySelector(`[data-message-id="${wanted}"]`);
    if (!view || !row)
      return { top: Number.NaN, height: 0, button: false, fromEnd: Number.NaN };
    const button = document.querySelector(
      "[data-slot=message-scroller-button]",
    );
    return {
      top: Math.round(
        row.getBoundingClientRect().top - view.getBoundingClientRect().top,
      ),
      height: view.clientHeight,
      button: button?.getAttribute("data-active") === "true",
      fromEnd: Math.max(
        0,
        Math.round(view.scrollHeight - view.scrollTop - view.clientHeight),
      ),
    };
  }, id);
}

/** The answer's place once the view has held still for half a second. */
async function restingAnswer(
  page: Page,
  id = BRIEF_ANSWER,
): Promise<AnswerPlace> {
  let last = "";
  let same = 0;
  return waitUntil(
    async () => {
      const place = await answerPlace(page, id);
      const now = JSON.stringify(place);
      same = now === last ? same + 1 : 0;
      last = now;
      return same >= 5 && place;
    },
    () => `the answer ${id} to hold still for half a second (last at ${last})`,
    { every: 100 },
  );
}

/** Opened on the answer's start: its first line at the top of the view, the way to the end offered. */
function expectOnTheAnswersStart(place: AnswerPlace) {
  expect(place.top).toBeGreaterThanOrEqual(0);
  // Within the transcript's own top padding and a line of the turn before it.
  expect(place.top).toBeLessThanOrEqual(80);
  expect(place.fromEnd).toBeGreaterThan(0);
  expect(place.button).toBe(true);
}

const SIZES = [
  { width: 1440, height: 900 },
  { width: 480, height: 900 },
] as const;

/**
 * WHERE A CONVERSATION OPENS WHEN A BOT HAS SAID SOMETHING THE PERSON HASN'T READ.
 *
 * Reported on the Chief of Staff's chat: it opened at the bottom of its morning brief, a card taller
 * than the window, with the brief's opening lines above the fold. A conversation with a Bot's new
 * answer now opens where that answer starts, as Teams opens a chat on the last message read and
 * Slack offers to start where you left off, with the scroll-to-end button there to take the person
 * to the newest line, as Teams' jump to newest does; one with
 * nothing new still opens at its newest message (the tests above, and the read one here). The same
 * for every Bot: it is the conversation's own transcript and the conversation's last-read time, not
 * anything a Bot sends.
 *
 * The conversation is opened as the route opens it, marking it read as it does, so the place is
 * decided from what was unread before the mark, not after.
 */
describe.skipIf(!asked)("a conversation with an answer not read yet", () => {
  for (const engine of engines) {
    for (const size of SIZES)
      for (const pageTheme of ["light", "dark"] as const)
        test(`opens where the unread answer starts, in ${engine}, ${pageTheme}, at ${size.width}px`, async () => {
          Object.assign(brief, { unread: true, lagOnce: false, live: false });
          theme = pageTheme;
          const page = await open(engine, "brief-conversation", size);
          try {
            await page
              .locator(`[data-message-id="${BRIEF_ANSWER}"]`)
              .waitFor({ timeout: 20_000 });
            await still(page);
            const place = await restingAnswer(page);
            await shoot(page, `unread-${engine}-${pageTheme}-${size.width}`);
            expectOnTheAnswersStart(place);
          } finally {
            theme = "light";
            await page.close();
          }
        }, 60_000);

    test(`with nothing new, opens at its newest message as before, in ${engine}`, async () => {
      Object.assign(brief, { unread: false, lagOnce: false, live: false });
      const page = await open(engine, "brief-conversation", SIZES[0]);
      try {
        await page
          .locator(`[data-message-id="${BRIEF_ANSWER}"]`)
          .waitFor({ timeout: 20_000 });
        await still(page);
        const place = await restingAnswer(page);
        await shoot(page, `read-${engine}`);
        expect(place.fromEnd).toBeLessThanOrEqual(8);
        expect(place.button).toBe(false);
        // The answer is taller than the view, so at the end its start is above the top.
        expect(place.top).toBeLessThan(0);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`opened from the sidebar, opens where the unread answer starts, and the scroll-to-end button goes to the newest line, in ${engine}`, async () => {
      Object.assign(brief, { unread: true, lagOnce: false, live: false });
      const page = await open(engine, "short-conversation", SIZES[0]);
      try {
        await page
          .getByText("Here are the notes from today.")
          .waitFor({ timeout: 20_000 });
        await switchTo(page, "Morning brief");
        await page
          .locator(`[data-message-id="${BRIEF_ANSWER}"]`)
          .waitFor({ timeout: 20_000 });
        await still(page);
        expectOnTheAnswersStart(await restingAnswer(page));
        await page.locator("[data-slot=message-scroller-button]").click();
        await still(page);
        const atEnd = await restingAnswer(page);
        expect(atEnd.fromEnd).toBeLessThanOrEqual(8);
        expect(atEnd.button).toBe(false);
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`opens where the unread answer starts when it arrives a moment after the conversation is drawn, in ${engine}`, async () => {
      Object.assign(brief, { unread: true, lagOnce: true, live: false });
      const page = await open(engine, "brief-conversation", SIZES[0]);
      try {
        await page
          .locator(`[data-message-id="${BRIEF_ANSWER}"]`)
          .waitFor({ timeout: 20_000 });
        await sleep(READ_MS * 2);
        await still(page);
        const place = await restingAnswer(page);
        await shoot(page, `unread-read-behind-${engine}`);
        expectOnTheAnswersStart(place);
      } finally {
        brief.lagOnce = false;
        await page.close();
      }
    }, 60_000);

    /*
     * Opened while the Bot is still writing the answer, as a Chief of Staff's first look or morning
     * brief can be: it opens on the answer's start and stays there as the rest is written below,
     * rather than following the newest line down past what the person is reading.
     */
    test(`opened while the answer is still being written, stays on its start as the rest comes in below, in ${engine}`, async () => {
      Object.assign(brief, { unread: true, lagOnce: false, live: true });
      const page = await open(engine, "brief-conversation", SIZES[0]);
      try {
        await page
          .locator(`[data-message-id="${BRIEF_ANSWER}"]`)
          .waitFor({ timeout: 20_000 });
        // Written to its last paragraph.
        await page
          .getByText("That is everything for this morning.")
          .waitFor({ timeout: 20_000 });
        await still(page);
        const place = await restingAnswer(page);
        await shoot(page, `unread-live-${engine}`);
        if (place.top < 0 || place.top > 80 || !place.button)
          console.error(
            `The view's timeline, live: ${JSON.stringify(place)} ${JSON.stringify(await page.evaluate(() => (window as unknown as { __tl: unknown }).__tl))}`,
          );
        expectOnTheAnswersStart(place);
      } finally {
        brief.live = false;
        await page.close();
      }
    }, 60_000);
  }
});

/** The replies conversation's rows have drawn and the view has held still. */
async function openReplies(
  engine: string,
  list: typeof replies.list,
  size: { width: number; height: number } = SIZES[0],
): Promise<Page> {
  replies.list = list;
  marks.length = 0;
  const page = await open(engine, "replies-conversation", size);
  await page
    .locator(`[data-message-id="${REPLIES_NEWEST}"]`)
    .waitFor({ timeout: 20_000 });
  await still(page);
  return page;
}

/** The marks the page sent for the replies conversation, until one names `messageId`. */
async function markedThrough(messageId: string): Promise<unknown[]> {
  const bodies = () =>
    marks
      .filter((mark) => mark.path.includes("/replies-conversation/"))
      .map((mark) => mark.body);
  await waitUntil(
    () =>
      bodies().some(
        (body) => (body as { messageId?: string })?.messageId === messageId,
      ),
    () =>
      `a read mark through ${messageId} (marks so far: ${JSON.stringify(bodies())})`,
    { every: 100 },
  );
  return bodies();
}

/**
 * SEVERAL REPLIES UNREAD OPEN ON THE OLDEST OF THEM.
 *
 * A one-Bot conversation opened on its newest answer's start, decided from what was unread; with no
 * time on a one-Bot conversation's messages, "the newest answer" was everything since the person's
 * last message. Where a Bot spoke several times since (the Chief of Staff's looks and briefs, a
 * routine's runs), that opened on replies the person had already read, or past the first one they
 * hadn't. Teams opens a chat on the last message read and Slack "where you left off": the list now
 * says which message the person last had on screen (`lastReadMessageId`), and the conversation opens
 * on the first thing the Bot said after it. Every Bot, built-in or connected: it is the transcript and
 * the person's own read, nothing a Bot sends.
 *
 * Asserted on the row's position by its message id and the scroll-to-end button's state, not words.
 */
describe.skipIf(!asked)(
  "a conversation with several replies not read yet",
  () => {
    for (const engine of engines) {
      for (const size of SIZES)
        for (const pageTheme of ["light", "dark"] as const)
          test(`opens on the oldest unread reply, in ${engine}, ${pageTheme}, at ${size.width}px`, async () => {
            theme = pageTheme;
            const page = await openReplies(engine, "marker", size);
            try {
              const place = await restingAnswer(page, REPLIES_UNREAD[0]);
              await shoot(
                page,
                `oldest-unread-${engine}-${pageTheme}-${size.width}`,
              );
              expectOnTheAnswersStart(place);
              // Not on what was read before it.
              expect((await answerPlace(page, REPLIES_READ)).top).toBeLessThan(
                0,
              );
            } finally {
              theme = "light";
              await page.close();
            }
          }, 60_000);

      test(`marks the conversation read through the newest reply on screen, in ${engine}`, async () => {
        const page = await openReplies(engine, "marker");
        try {
          const bodies = await markedThrough(REPLIES_NEWEST);
          expect(bodies).toContainEqual({ messageId: REPLIES_NEWEST });
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`with nothing new, opens at its newest message, in ${engine}`, async () => {
        const page = await openReplies(engine, "read");
        try {
          const place = await restingAnswer(page, REPLIES_NEWEST);
          await shoot(page, `oldest-unread-read-${engine}`);
          expect(place.fromEnd).toBeLessThanOrEqual(8);
          expect(place.button).toBe(false);
        } finally {
          await page.close();
        }
      }, 60_000);

      /*
       * A server from before `lastReadMessageId` says nothing of where the person left off: the
       * conversation opens as it did before, where the Bot's newest answer starts (everything since the
       * person's last message), with the way to the end offered.
       */
      test(`from a server that doesn't say where the person left off, opens as before, in ${engine}`, async () => {
        const page = await openReplies(engine, "older-server");
        try {
          const place = await restingAnswer(page, "replies-answer");
          await shoot(page, `oldest-unread-older-server-${engine}`);
          expectOnTheAnswersStart(place);
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  },
);
