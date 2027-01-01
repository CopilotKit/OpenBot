import { afterAll, beforeAll, describe, expect } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page, Request } from "playwright-core";
import { compile } from "tailwindcss";
import { IMPORT_SOURCES } from "@/components/imports/sources";
import { MEMORY_PROMPT } from "@/components/imports/sources/memory-prompt";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { ListBotsResponse } from "@/lib/api/generated/bots/bots.zod";
import {
  GetConversationResponse,
  ListConversationsResponse,
} from "@/lib/api/generated/conversations/conversations.zod";
import {
  AddImportedProjectInstructionsBody,
  AddImportedProjectInstructionsResponse,
  CreateAssistantImportBody,
  CreateAssistantImportResponse,
  GetAssistantImportResponse,
  GetImportReminderResponse,
  ListAssistantImportsResponse,
  StartAssistantImportResponse,
  UpdateImportReminderBody,
  UpdateImportReminderResponse,
  UploadAssistantImportPartResponse,
} from "@/lib/api/generated/imports/imports.zod";
import type {
  AssistantImport,
  ConversationSummary,
  ImportReminder,
  ImportSummary,
} from "@/lib/api/generated/model";
import { packFiles } from "@/lib/imports/pack";
import { PROJECT_PROMPT } from "@/lib/imports/project-prompt";
import {
  atTestEnd,
  endWaitsAfterAll,
  waitUntil,
} from "../../tests/support/wait-until";
import { personBody } from "./accounts-api";
import { answerAppsApi } from "./apps-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { addStyle } from "./page-style";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Importing a ChatGPT export, on the app's real route tree in a real browser.
 *
 * The server is held in this test (so what it holds survives a reload) and answers at the API's
 * addresses, every answer checked against the generated response schema and every body the app
 * sends against the request schema:
 *
 * - Settings, Import lists ChatGPT. Its screen says how to get the export and takes the zip. The
 *   file goes up a part at a time, its progress drawn as it goes, and every byte arrives once, in
 *   order. Once it is in, the import starts and the screen moves on to it: how far it has got while
 *   the server brings it in, then what came in, each kind with its counts, and the notes.
 * - An upload that stops says why. Try again carries on the same import, sending only the parts
 *   that didn't arrive.
 * - Files added together (a source whose export comes in several files) go up as one import: one
 *   zip of all of them, so the importer reads every part at once.
 * - A project that came over without its name and instructions (ChatGPT's export holds neither) is
 *   listed on its import, and leads to the project prompt; its answer, pasted, gives the Bot both.
 * - An imported conversation is marked "Imported from ChatGPT" in the conversations list and on
 *   its own page. While a fresh export is due, a bar over every page says so and leads to the
 *   ChatGPT screen; turning the reminder off on the Import screen takes the bar away.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/import-screens-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each screen is saved as import-<screen>-<engine>-<theme>-<width>.png.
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
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";
const ME = `${ORGANIZATION}/people/me`;
const IMPORTS = `${ORGANIZATION}/assistant-imports`;

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
type Theme = "light" | "dark";
type Window = { width: number; height: number };

/** The part size this server picks, small so a test file goes in several parts. */
const PART_BYTES = 64 * 1024;
const MAX_FILE_BYTES = 10 * 1024 * 1024 * 1024;
const NOW = "2026-12-08T10:00:00.000Z";
/**
 * The moment every page is drawn at: the day its data is from. On the real clock "Dec 8" became
 * "Dec 8, 2026" at midnight UTC on 1 January 2027, and the test that reads it went red on every branch.
 */
const DRAWN_AT = new Date("2026-12-08T12:00:00.000Z");

/** A zip of `files`, stored (no compression), as any zip tool writes one. */
function zip(files: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of files) {
    const crc = Bun.hash.crc32(data);
    const fileName = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(fileName.length, 26);
    locals.push(local, fileName, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x21, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(fileName.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, fileName);
    offset += 30 + fileName.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** One ChatGPT conversation as its export writes it: a tree of messages and the node last shown. */
function chatgptConversation(id: string, title: string, turns: string[]) {
  const mapping: Record<string, unknown> = {
    root: { id: "root", message: null, parent: null, children: [] },
  };
  let parent = "root";
  turns.forEach((text, index) => {
    const node = `${id}-${index}`;
    mapping[node] = {
      id: node,
      message: {
        id: node,
        author: { role: index % 2 === 0 ? "user" : "assistant" },
        create_time: 1764583200 + index * 60,
        content: { content_type: "text", parts: [text] },
      },
      parent,
      children: [],
    };
    (mapping[parent] as { children: string[] }).children.push(node);
    parent = node;
  });
  return {
    id,
    conversation_id: id,
    title,
    create_time: 1764583200,
    update_time: 1764583200 + turns.length * 60,
    mapping,
    current_node: parent,
  };
}

/**
 * A ChatGPT export as ChatGPT emails it: conversations.json, user.json and a picture from a
 * conversation, a little over 300KB so it goes in five parts. Made up; nobody's real data.
 */
const EXPORT = {
  name: "chatgpt-export.zip",
  mimeType: "application/zip",
  buffer: zip([
    {
      name: "conversations.json",
      data: Buffer.from(
        JSON.stringify([
          chatgptConversation("c1", "Sourdough starter schedule", [
            "How often should I feed a sourdough starter kept in the fridge?",
            "Once a week is enough. Take it out, discard half, feed it equal weights of flour and water.",
          ]),
          chatgptConversation("c2", "Harbour tide tables", [
            "When is high tide at Porthleven on Saturday?",
            "I can't check live tables, but the harbour office publishes them each week.",
          ]),
        ]),
      ),
    },
    {
      name: "user.json",
      data: Buffer.from(
        JSON.stringify({ id: "user-example", email: "sam@example.com" }),
      ),
    },
    { name: "file-Ab12Cd34-starter.png", data: randomBytes(300 * 1024) },
  ]),
};

/** The first source whose export can come as several files (Claude's zips), when one is listed. */
const SEVERAL = IMPORT_SOURCES.find((source) => source.file?.multiple);

/** An export in two zips, as a large one comes: about 100KB each, so the two go in four parts. */
const PARTS = [1, 2].map((number) => ({
  name: `data-2026-12-08-part-${number}.zip`,
  mimeType: "application/zip",
  buffer: zip([
    {
      name: number === 1 ? "projects.json" : "conversations.json",
      data: randomBytes(100 * 1024),
    },
  ]),
}));

const NONE = { added: 0, updated: 0, unchanged: 0, skipped: 0 };
/** What the server says the export brought, once done. */
const SUMMARY: ImportSummary = {
  conversations: { added: 12, updated: 3, unchanged: 1265, skipped: 0 },
  bots: NONE,
  routines: NONE,
  skills: NONE,
  memories: NONE,
  instructions: "added",
  apps: NONE,
  reconnect: [],
  notes: [
    {
      code: "branch-left",
      message:
        "Earlier versions of 9 edited or regenerated answers were left out. The version you last saw came in.",
      count: 9,
    },
    {
      code: "file-missing",
      message:
        "2 pictures named in your conversations weren't in the export, so those messages came in without them.",
      count: 2,
    },
  ],
};

const BOT = {
  ...getGetBotResponseMock().bot,
  id: "bot-helper",
  name: "Helper",
  title: "Everyday help",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  visibility: "public" as const,
  runsOnOpenBotModel: false,
  packageBotId: null,
};

/** A conversation brought in from ChatGPT, with Helper to carry it on. */
const IMPORTED_CONVERSATION: ConversationSummary = {
  id: "conv-sourdough",
  name: "Helper",
  botIds: [BOT.id],
  threadId: "thread-sourdough",
  active: true,
  lastMessageAt: "2025-12-01T10:01:00.000Z",
  summary: "Sourdough starter schedule",
  opening: "How often should I feed a sourdough starter kept in the fridge?",
  lastMessage:
    "Once a week is enough. Take it out, discard half, feed it equal weights of flour and water.",
  lastMessageBotId: BOT.id,
  createdAt: "2025-12-01T10:00:00.000Z",
  pinned: false,
  lastReadAt: "2025-12-01T10:01:00.000Z",
  canRename: true,
  task: false,
  work: [],
  importedFrom: {
    source: "chatgpt",
    sourceName: "ChatGPT",
    importedAt: "2026-11-02T10:04:00.000Z",
  },
};
/** One started here, with no mark. */
const OWN_CONVERSATION: ConversationSummary = {
  ...IMPORTED_CONVERSATION,
  id: "conv-garden",
  threadId: "thread-garden",
  summary: "Planting plan for the garden",
  opening: "What should I plant in March?",
  lastMessage: "Broad beans, peas and early potatoes.",
  lastMessageAt: "2026-12-07T09:00:00.000Z",
  createdAt: "2026-12-07T08:59:00.000Z",
  lastReadAt: "2026-12-07T09:00:00.000Z",
  importedFrom: undefined,
};

type Answer = { status: number; json: unknown };

const problem = (status: number, code: string, detail: string): Answer => ({
  status,
  json: {
    type: `https://open.bot/errors/${code.toLowerCase().replaceAll("_", "-")}`,
    title: detail,
    status,
    detail,
    code,
  },
});

const DESKTOP_SYNC = "aim_0000000000000005";
const DESKTOP_SYNC_WITH_APPS = "aim_0000000000000006";
const SECRETS_KEPT =
  "Keys and tokens in your app settings stayed on your computer. Connect those apps again here.";
const GITHUB_TO_RECONNECT = { appId: "github", appName: "GitHub" };

/**
 * A Claude Code sync OpenBot Desktop sent: an upload the person never picked, named by Desktop,
 * whose agent settings held a key that stayed on the computer. It brought no apps.
 */
function desktopSync(): AssistantImport {
  return {
    id: DESKTOP_SYNC,
    status: "imported",
    source: "claude-code",
    sourceName: "Claude Code",
    fileName: "claude-code-sync.zip",
    sizeBytes: 1024,
    partBytes: 33554432,
    partCount: 1,
    maxFileBytes: MAX_FILE_BYTES,
    receivedParts: [1],
    createdAt: NOW,
    finishedAt: NOW,
    reconnect: [],
    summary: {
      ...SUMMARY,
      conversations: { added: 2, updated: 1, unchanged: 0, skipped: 0 },
      instructions: "unchanged",
      notes: [{ code: "secret-dropped", message: SECRETS_KEPT, count: 1 }],
    },
  };
}

/** A ChatGPT import that brought two projects, which its export names only by their conversations. */
function importedWithProjects(): AssistantImport {
  return {
    id: "aim_0000000000000001",
    status: "imported",
    source: "chatgpt",
    sourceName: "ChatGPT",
    fileName: "chatgpt-export.zip",
    sizeBytes: 73400320,
    partBytes: 33554432,
    partCount: 3,
    maxFileBytes: MAX_FILE_BYTES,
    receivedParts: [1, 2, 3],
    createdAt: NOW,
    finishedAt: NOW,
    reconnect: [],
    summary: {
      ...SUMMARY,
      bots: { added: 2, updated: 0, unchanged: 0, skipped: 0 },
      projects: [
        {
          botId: "agt_cabinet_quotes",
          name: "ChatGPT project: Cabinet quotes",
          instructions: "missing",
        },
        {
          botId: "agt_half_marathon",
          name: "Half marathon plan",
          instructions: "added",
        },
      ],
    },
  };
}

/** A project's answer to the project prompt, as ChatGPT gives it: a code block, and a line after. */
const PROJECT_ANSWER = [
  "```",
  "PROJECT NAME: Kitchen remodel",
  "INSTRUCTIONS:",
  "You help me plan the kitchen remodel. Keep a running budget and flag anything over 500.",
  "",
  "Always compare at least two quotes.",
  "END OF INSTRUCTIONS",
  "```",
  "That's everything set in this project.",
].join("\n");

/** One OpenBot's server, as far as these screens ask it. */
class FakeServer {
  imports: AssistantImport[] = [];
  reminder: ImportReminder = { enabled: true, everyDays: 30, due: [] };
  conversations: ConversationSummary[] = [OWN_CONVERSATION];
  /** Every request this server could not answer. */
  unanswered: string[] = [];
  /** Every import created, as its body was sent. */
  created: unknown[] = [];
  /** Every part that arrived, by import, in the order it did, with its bytes where they're seen. */
  parts: { importId: string; part: number; bytes: Buffer | null }[] = [];
  /**
   * Whether this browser shows a request's body to the test. Playwright gives none for WebKit
   * (its own post-data tests expect that), so there the parts are counted, not weighed.
   */
  bodiesSeen = true;
  /** How many times each import was started. */
  starts = new Map<string, number>();
  /** The reminder changes the app sent. */
  reminderChanges: unknown[] = [];
  /** Parts answered with a refusal, once each. */
  refuse = new Set<number>();
  /** Holds every part until released: the seconds a real upload takes. */
  held: Promise<void> | null = null;
  /** Every write's Idempotency-Key, to see that each is there and none repeats. */
  keys: string[] = [];
  /** Every answer to the project prompt the app sent, by the project's Bot. */
  answers: { botId: string; answer: string }[] = [];

  hold(): () => void {
    let release = () => {};
    this.held = new Promise((resolve) => {
      release = () => {
        this.held = null;
        resolve();
      };
    });
    return release;
  }

  find(id: string): AssistantImport | undefined {
    return this.imports.find((one) => one.id === id);
  }

  /** The import moves on, as the server's worker moves it. */
  importing(id: string, conversations: number) {
    const one = this.find(id);
    if (!one) throw new Error(`no import ${id}`);
    Object.assign(one, {
      status: "importing",
      source: "chatgpt",
      sourceName: "ChatGPT",
      progress: {
        stage: "conversations",
        conversations,
        conversationsTotal: 1280,
      },
    });
  }

  finish(id: string) {
    const one = this.find(id);
    if (!one) throw new Error(`no import ${id}`);
    one.status = "imported";
    one.summary = SUMMARY;
    one.reconnect = [];
    one.finishedAt = "2026-12-08T10:04:00.000Z";
    delete one.progress;
    this.conversations = [IMPORTED_CONVERSATION, ...this.conversations];
  }

  async answer(request: Request): Promise<Answer> {
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;
    if (method !== "GET") {
      const key = request.headers()["idempotency-key"];
      if (path.startsWith(IMPORTS) || path.endsWith("/import-reminder")) {
        expect(key?.length ?? 0).toBeGreaterThan(0);
        expect(this.keys).not.toContain(key);
        this.keys.push(key ?? "");
      }
    }

    if (path === IMPORTS && method === "POST") {
      const sent = request.postDataJSON();
      const body = CreateAssistantImportBody.parse(sent);
      this.created.push(sent);
      const one: AssistantImport = {
        id: `aim_${String(this.imports.length + 1).padStart(16, "0")}`,
        status: "waiting-for-file",
        ...(body.source ? { source: body.source } : {}),
        ...(body.fileName ? { fileName: body.fileName } : {}),
        sizeBytes: body.sizeBytes,
        partBytes: PART_BYTES,
        partCount: Math.ceil(body.sizeBytes / PART_BYTES),
        maxFileBytes: MAX_FILE_BYTES,
        receivedParts: [],
        createdAt: NOW,
      };
      this.imports.unshift(one);
      return { status: 201, json: CreateAssistantImportResponse.parse(one) };
    }
    if (path === IMPORTS && method === "GET")
      return {
        status: 200,
        json: ListAssistantImportsResponse.parse({
          items: this.imports,
          nextCursor: null,
        }),
      };
    const part = /\/assistant-imports\/([^/]+)\/parts\/(\d+)$/.exec(path);
    if (part && method === "PUT") {
      const one = this.find(part[1] ?? "");
      if (!one) return problem(404, "ASSISTANT_IMPORT_NOT_FOUND", "Not here.");
      const number = Number(part[2]);
      if (this.refuse.delete(number))
        return problem(
          400,
          "VALIDATION_FAILED",
          "Part 2 didn't arrive whole. Add the file again.",
        );
      if (this.held) await this.held;
      const bytes = this.bodiesSeen
        ? (request.postDataBuffer() ?? Buffer.alloc(0))
        : null;
      const [start, end] = [
        (number - 1) * one.partBytes,
        Math.min(number * one.partBytes, one.sizeBytes),
      ];
      if (bytes) expect(bytes.length).toBe(end - start);
      this.parts.push({ importId: one.id, part: number, bytes });
      if (!one.receivedParts.includes(number)) one.receivedParts.push(number);
      one.receivedParts.sort((a, b) => a - b);
      one.status =
        one.receivedParts.length === one.partCount ? "ready" : "receiving";
      return {
        status: 200,
        json: UploadAssistantImportPartResponse.parse(one),
      };
    }
    const start = /\/assistant-imports\/([^/]+)\/start$/.exec(path);
    if (start && method === "POST") {
      const one = this.find(start[1] ?? "");
      if (!one) return problem(404, "ASSISTANT_IMPORT_NOT_FOUND", "Not here.");
      this.starts.set(one.id, (this.starts.get(one.id) ?? 0) + 1);
      expect(one.receivedParts.length).toBe(one.partCount);
      one.status = "importing";
      one.startedAt = NOW;
      one.progress = { stage: "reading", conversations: 0 };
      return { status: 202, json: StartAssistantImportResponse.parse(one) };
    }
    const project =
      /\/assistant-imports\/([^/]+)\/projects\/([^/]+)\/instructions$/.exec(
        path,
      );
    if (project && method === "POST") {
      const one = this.find(project[1] ?? "");
      const entry = one?.summary?.projects?.find(
        (each) => each.botId === project[2],
      );
      if (!one?.summary || !entry)
        return problem(404, "ASSISTANT_IMPORT_NOT_FOUND", "Not here.");
      const { answer } = AddImportedProjectInstructionsBody.parse(
        request.postDataJSON(),
      );
      this.answers.push({ botId: entry.botId, answer });
      // As the server reads it: the name after PROJECT NAME:, and instructions to END.
      const name = /^PROJECT NAME:\s*(.+)$/m.exec(answer)?.[1]?.trim();
      if (!name || !/^INSTRUCTIONS:\s*$/m.test(answer))
        return problem(
          422,
          "IMPORT_PROJECT_ANSWER_NOT_RECOGNIZED",
          "That answer doesn't have the project's instructions in it. Paste the prompt into a chat in the project, then paste its whole answer here.",
        );
      one.summary = {
        ...one.summary,
        projects: one.summary.projects?.map((each) =>
          each === entry ? { ...each, name, instructions: "added" } : each,
        ),
      };
      return {
        status: 200,
        json: AddImportedProjectInstructionsResponse.parse(one),
      };
    }
    const single = /\/assistant-imports\/([^/]+)$/.exec(path);
    if (single && method === "GET") {
      const one = this.find(single[1] ?? "");
      if (!one) return problem(404, "ASSISTANT_IMPORT_NOT_FOUND", "Not here.");
      return { status: 200, json: GetAssistantImportResponse.parse(one) };
    }
    if (path === `${ORGANIZATION}/import-reminder`) {
      if (method === "PATCH") {
        const sent = request.postDataJSON();
        const body = UpdateImportReminderBody.parse(sent);
        this.reminderChanges.push(sent);
        this.reminder = {
          ...this.reminder,
          ...body,
          due: body.enabled === false ? [] : this.reminder.due,
        };
        return {
          status: 200,
          json: UpdateImportReminderResponse.parse(this.reminder),
        };
      }
      return {
        status: 200,
        json: GetImportReminderResponse.parse(this.reminder),
      };
    }

    if (path === `${ORGANIZATION}/conversations` && method === "GET")
      return {
        status: 200,
        json: ListConversationsResponse.parse({
          conversations: this.conversations,
          nextCursor: null,
        }),
      };
    const conversation = /\/conversations\/([^/]+)$/.exec(path);
    if (conversation && method === "GET") {
      const found = this.conversations.find(
        (one) => one.id === conversation[1],
      );
      if (found)
        return {
          status: 200,
          json: GetConversationResponse.parse({ conversation: found }),
        };
    }
    // The imported conversation's messages, as they came from ChatGPT; none in the other.
    const thread = /\/threads\/([^/]+)\/messages$/.exec(path);
    if (thread)
      return {
        status: 200,
        json: {
          messages:
            thread[1] === IMPORTED_CONVERSATION.threadId
              ? [
                  {
                    id: "c1-0",
                    role: "user",
                    content: IMPORTED_CONVERSATION.opening,
                  },
                  {
                    id: "c1-1",
                    role: "assistant",
                    content: IMPORTED_CONVERSATION.lastMessage,
                  },
                ]
              : [],
        },
      };
    if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
      return { status: 200, json: { sessions: [], nextCursor: null } };
    if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
      return { status: 204, json: null };
    if (path === `${ORGANIZATION}/bots` && method === "GET")
      return {
        status: 200,
        json: ListBotsResponse.parse({ bots: [BOT], nextCursor: null }),
      };
    if (path === `${ORGANIZATION}/bots/${BOT.id}`)
      return { status: 200, json: { bot: BOT } };
    if (path === `${ME}/preferences`)
      return {
        status: 200,
        json: {
          messageListEmphasis: "thread",
          selfHostBannerDismissed: false,
          dismissedNotices: [],
          noticesDue: [],
          narration: null,
          skin: "openbot",
          proactive: "on",
          modelPicker: null,
        },
      };
    if (path === ME && method === "GET")
      return {
        status: 200,
        json: {
          person: personBody({
            id: "sam",
            name: "Sam Rivera",
            email: "sam@example.com",
            role: "member",
            onboarding: { step: 1, completedAt: "2026-11-21T10:05:00.000Z" },
          }),
          openbotVersion: "v1.2.14",
        },
      };
    if (path === `${ORGANIZATION}/deployment`)
      return {
        status: 200,
        json: {
          generativeUi: true,
          selfHostBanner: false,
          localEvaluation: false,
          edition: "team",
          authProviders: [],
          ssoConfigured: false,
          ssoRequired: false,
          hostedSignIn: false,
        },
      };
    if (path === `${ORGANIZATION}/settings/apps` && method === "GET")
      return { status: 200, json: { lockedDown: true } };
    if (path === `${ME}/connections` && method === "GET")
      return { status: 200, json: { connections: [], nextCursor: null } };
    if (path.includes("/linked-account"))
      return problem(
        503,
        "LINKED_ACCOUNTS_UNAVAILABLE",
        "No linked accounts here.",
      );
    const apps = answerAppsApi(url.toString(), { method }, { servers: [] });
    if (apps) return { status: apps.status, json: await apps.json() };
    this.unanswered.push(`${method} ${path}`);
    return problem(404, "NOT_FOUND", "Not found.");
  }
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "import-screens.fixture.tsx")],
    target: "browser",
    // An optional map renderer a library loads only when asked to draw a map; not installed.
    external: ["maplibre-gl"],
    // `@/lib/marks` is Vite's `import.meta.glob`, so no brand marks, as in the other browser tests.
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
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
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
let script: string;

beforeAll(async () => {
  if (!asked) return;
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
}, BROWSER_TEARDOWN_MS);

/** The page at `path`, its server answering from `server`. */
async function open(
  path: string,
  server: FakeServer,
  engine: string,
  theme: Theme = "light",
  window: Window = WIDE,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  server.bodiesSeen = engine !== "webkit";
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  // Closed when the test ends, however it ends: a wait that never ends never reaches its `finally`.
  atTestEnd(() => page.close());
  await page.clock.setFixedTime(DRAWN_AT);
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  // Nothing leaves for another site: a vendor's page is an empty one.
  await page.context().route(
    (url) => url.origin !== ORIGIN && url.protocol.startsWith("http"),
    (route) => route.fulfill({ contentType: "text/html", body: "" }),
  );
  await page.route(`${ORIGIN}/**`, async (route) => {
    const where = new URL(route.request().url()).pathname;
    if (where === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, where.split("/").pop() ?? "");
    if (where.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (where.startsWith("/api/")) {
      const { status, json } = await server.answer(route.request());
      // A request the page gave up on while the server held it has nobody to answer.
      return route
        .fulfill(
          status === 204
            ? { status }
            : {
                status,
                json,
                headers:
                  status >= 400
                    ? { "content-type": "application/problem+json" }
                    : {},
              },
        )
        .catch(() => undefined);
    }
    if (where.includes(".")) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

/** Style the page for every class it draws now. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await addStyle(page, await stylesheet([...new Set(classes)]));
  await still(page);
}

async function shoot(
  page: Page,
  screen: string,
  engine: string,
  theme: Theme = "light",
  window: Window = WIDE,
) {
  if (!shots) return;
  await style(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(
      shots,
      `import-${screen}-${engine}-${theme}-${window.width}.png`,
    ),
  });
}

/** What a person would see wrong: sideways scroll, or a control cut off at the side. */
async function measured(page: Page) {
  await style(page);
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const column = document.querySelector(
      "[data-slot=page-header]",
    )?.parentElement;
    const cut = [
      ...(column?.querySelectorAll("button, a, [data-slot=item] *") ?? []),
    ]
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return rect.width > 1 && rect.height > 1;
      })
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map(
        (control) =>
          control.textContent?.trim() ||
          control.getAttribute("aria-label") ||
          control.tagName,
      );
    return { sideways: document.documentElement.scrollWidth > innerWidth, cut };
  });
}
const FINE = { sideways: false, cut: [] };

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name }).waitFor();
const path = (page: Page) => new URL(page.url()).pathname;

/** The parts of `importId` that arrived, put back together in order, are `whole`, byte for byte. */
function arrivedWhole(server: FakeServer, importId: string, whole: Buffer) {
  // Where the browser hides request bodies, which parts arrived is checked on its own.
  if (!server.bodiesSeen) return;
  const byPart = new Map<number, Buffer>();
  for (const one of server.parts)
    if (one.importId === importId && one.bytes) byPart.set(one.part, one.bytes);
  const together = Buffer.concat(
    [...byPart.entries()].sort(([a], [b]) => a - b).map(([, bytes]) => bytes),
  );
  expect(together.equals(whole)).toBe(true);
}

describe.concurrent.skipIf(!asked)("importing a ChatGPT export", () => {
  endWaitsAfterAll();
  for (const engine of engines)
    test(`the export goes up in parts, imports, and says what came in, in ${engine}`, async () => {
      const server = new FakeServer();
      server.reminder = { enabled: false, everyDays: 30, due: [] };
      const page = await open("/settings/import", server, engine);
      try {
        await heading(page, "Import");
        await shoot(page, "start", engine);
        await page.getByRole("link", { name: /^ChatGPT/ }).click();
        await heading(page, "Import from ChatGPT");
        expect(path(page)).toBe("/settings/import/chatgpt");
        await expectSettled(() =>
          page
            .getByRole("link", { name: "Open ChatGPT's data controls" })
            .getAttribute("href"),
        ).toBe("https://chatgpt.com/#settings/DataControls");
        await shoot(page, "chatgpt", engine);

        // The parts are held while the screen draws how far the upload has got.
        const release = server.hold();
        await page.locator("input[type=file]").setInputFiles(EXPORT);
        const uploading = page.locator("[data-slot=export-upload]");
        await uploading.waitFor();
        await expectSettled(() => uploading.textContent()).toContain(
          "chatgpt-export.zip",
        );
        await expectSettled(() => uploading.textContent()).toContain(
          "Keep this page open until it's done.",
        );
        // Back is held while the file goes: leaving would stop it.
        await expectSettled(() =>
          page.getByRole("link", { name: "Import" }).count(),
        ).toBeLessThanOrEqual(1);
        await shoot(page, "uploading", engine);
        release();

        // Every part arrived once, and together they are the file.
        await page.waitForURL(/\/settings\/imports\/aim_/);
        const [one] = server.imports;
        expect(one).toBeDefined();
        if (!one) return;
        expect(server.created).toEqual([
          {
            sizeBytes: EXPORT.buffer.length,
            fileName: "chatgpt-export.zip",
            source: "chatgpt",
          },
        ]);
        expect(server.parts.map((part) => part.part).sort()).toEqual([
          1, 2, 3, 4, 5,
        ]);
        arrivedWhole(server, one.id, EXPORT.buffer);
        expect(server.starts.get(one.id)).toBe(1);

        // While the server brings it in, the page says how far it has got.
        server.importing(one.id, 412);
        await page
          .getByText("Bringing in conversations, 412 of 1,280")
          .waitFor();
        await expectSettled(() => page.textContent("body")).toContain(
          "You can leave this page.",
        );
        await shoot(page, "importing", engine);

        // Done: what came in, by kind, and the notes. The page moves on by itself.
        server.finish(one.id);
        await page
          .getByRole("heading", { level: 2, name: "What came in" })
          .waitFor();
        const conversations = page.locator("[data-summary-kind=conversations]");
        await expectSettled(() => conversations.textContent()).toContain(
          "12 new, 3 updated, 1,265 unchanged",
        );
        await expectSettled(() =>
          page.locator("[data-summary-kind=instructions]").textContent(),
        ).toContain("Added to your standing instructions.");
        await expectSettled(() =>
          page.locator("[data-note-code]").count(),
        ).toBe(2);
        await shoot(page, "summary", engine);

        // Back on Import, the list says what it brought.
        await page.getByRole("link", { name: "Import" }).first().click();
        await heading(page, "Import");
        const row = page.locator("[data-import-status=imported]");
        await row.waitFor();
        await expectSettled(() => row.textContent()).toContain(
          "12 new conversations, 3 updated, your custom instructions.",
        );
        await shoot(page, "list", engine);
        expect(
          server.unanswered.filter((one) => one.includes("import")),
        ).toEqual([]);
      } finally {
        await page.close();
      }
    }, 120_000);

  for (const engine of engines)
    test(`an upload that stops says why, and Try again sends only what didn't arrive, in ${engine}`, async () => {
      const server = new FakeServer();
      server.refuse.add(2);
      // Parts 1 and 3 are still going when part 2 is refused.
      const release = server.hold();
      const page = await open("/settings/import/chatgpt", server, engine);
      try {
        await heading(page, "Import from ChatGPT");
        await page.locator("input[type=file]").setInputFiles(EXPORT);
        const said = page.getByRole("alert");
        await said.waitFor();
        await expectSettled(() => said.textContent()).toBe(
          "Part 2 didn't arrive whole. Add the file again.",
        );
        /*
         * Regression: the parts still going kept telling their progress after the refusal, and
         * the upload's panel came back over the failure, stuck, with no way to try again. The
         * failure stops them: what they do after it changes nothing on the screen.
         */
        release();
        // The held parts are answered (the server has them), and whatever they set off has drawn.
        await waitUntil(
          () => server.parts.length >= 2,
          "the server to have the held parts",
        );
        await still(page);
        await expectSettled(() =>
          page.locator("[data-slot=export-upload]").count(),
        ).toBe(0);
        await expectSettled(() => said.textContent()).toBe(
          "Part 2 didn't arrive whole. Add the file again.",
        );
        await shoot(page, "stopped", engine);
        const [one] = server.imports;
        if (!one) throw new Error("no import");
        // No part after the first three was started once the upload stopped.
        expect(server.parts.some((part) => part.part > 3)).toBe(false);

        await page.getByRole("button", { name: "Try again" }).click();
        await page.waitForURL(/\/settings\/imports\/aim_/);
        // The same import, carried on: nothing made twice, and no part sent twice.
        expect(server.created.length).toBe(1);
        expect(server.imports.length).toBe(1);
        const sent = server.parts.map((part) => part.part);
        expect(sent.length).toBe(5);
        expect(new Set(sent).size).toBe(5);
        arrivedWhole(server, one.id, EXPORT.buffer);
        expect(server.starts.get(one.id)).toBe(1);
      } finally {
        await page.close();
      }
    }, 120_000);

  /*
   * Regression: each file picked went up as its own import, so an export split over files was read
   * a part at a time (a Grok Bot in two JSON files came over with no instructions; a Claude
   * conversation in the second zip lost its project, which the first zip holds). Files added
   * together are one import: one zip of all of them, sent once.
   */
  for (const engine of engines)
    test.skipIf(!SEVERAL)(
      `files added together go up as one import, in ${engine}`,
      async () => {
        if (!SEVERAL) return;
        const server = new FakeServer();
        const release = server.hold();
        const page = await open(
          `/settings/import/${SEVERAL.id}`,
          server,
          engine,
        );
        try {
          await heading(page, `Import from ${SEVERAL.name}`);
          await page.locator("input[type=file]").setInputFiles(PARTS);
          const uploading = page.locator("[data-slot=export-upload]");
          await uploading.waitFor();
          await expectSettled(() => uploading.textContent()).toContain(
            "2 files",
          );
          await shoot(page, "uploading-several", engine);
          release();

          await page.waitForURL(/\/settings\/imports\/aim_/);
          const packed = await packFiles(
            PARTS.map(
              (part) =>
                new File([new Uint8Array(part.buffer)], part.name, {
                  type: part.mimeType,
                }),
            ),
          );
          const bytes = Buffer.from(await packed.arrayBuffer());
          // One import, made once, of one zip holding both files.
          expect(server.created).toEqual([
            {
              sizeBytes: bytes.length,
              fileName: packed.name,
              source: SEVERAL.id,
            },
          ]);
          expect(server.imports.length).toBe(1);
          const [one] = server.imports;
          if (!one) throw new Error("no import");
          arrivedWhole(server, one.id, bytes);
          for (const part of PARTS)
            expect(bytes.includes(part.buffer)).toBe(true);
          expect(server.starts.get(one.id)).toBe(1);

          /*
           * Regression: the import was named after the zip the files were packed into
           * ("data-2026-12-08-part-1 and 1 more.zip"), a file the person never had. It is named
           * the way they picked them: the first file, and how many more.
           */
          expect(packed.name).toBe(
            "data-2026-12-08-part-1.zip and 1 more file",
          );
          await page
            .getByText(
              /^You added data-2026-12-08-part-1\.zip and 1 more file \(\d+ KB\) on /,
            )
            .waitFor();
          await shoot(page, "added-several", engine);
          expect(await page.content()).not.toContain("more.zip");
        } finally {
          await page.close();
        }
      },
      120_000,
    );

  for (const engine of engines)
    test(`an imported conversation says where it came from, and the reminder leads to a fresh export, in ${engine}`, async () => {
      const server = new FakeServer();
      server.conversations = [IMPORTED_CONVERSATION, OWN_CONVERSATION];
      server.reminder = {
        enabled: true,
        everyDays: 30,
        due: [
          {
            source: "chatgpt",
            sourceName: "ChatGPT",
            lastImportedAt: "2026-11-02T10:04:00.000Z",
          },
        ],
      };
      const page = await open(
        `/channel/${IMPORTED_CONVERSATION.id}`,
        server,
        engine,
      );
      try {
        const bar = page.getByRole("complementary", {
          name: "Import reminder",
        });
        await bar.waitFor();
        await expectSettled(() => bar.textContent()).toMatch(
          /^It's been \d+ days since you imported from ChatGPT\./,
        );
        // The list marks the imported one only.
        const marks = page.locator(
          "[data-slot=imported-from][title='Imported from ChatGPT']",
        );
        await marks.first().waitFor();
        await expectSettled(() => marks.count()).toBeGreaterThanOrEqual(1);
        // Its own page says it too, beside its name.
        await page
          .getByText("Imported from ChatGPT", { exact: true })
          .first()
          .waitFor();

        await page
          .getByText("Sourdough starter schedule", { exact: true })
          .first()
          .waitFor();
        await shoot(page, "conversation", engine);
        await bar.getByRole("button", { name: "Import again" }).click();
        await heading(page, "Import from ChatGPT");
        // The bar isn't on the screens it leads to.
        await expectSettled(() => bar.count()).toBe(0);

        await page.getByRole("link", { name: "Import" }).first().click();
        await heading(page, "Import");
        // The switch is drawn by its classes alone: unstyled, it has no size to press.
        await page.getByText("OpenBot reminds you every 30 days").waitFor();
        await style(page);
        const reminderSwitch = page.getByRole("switch", {
          name: "Remind me to import again",
        });
        await page
          .getByRole("switch", {
            name: "Remind me to import again",
            checked: true,
          })
          .waitFor();
        await reminderSwitch.click();
        await page
          .getByRole("switch", {
            name: "Remind me to import again",
            checked: false,
          })
          .waitFor();
        await page.getByText("OpenBot doesn't remind you.").waitFor();
        expect(server.reminderChanges).toEqual([{ enabled: false }]);
        await page.goto(`${ORIGIN}/`);
        await page.locator("[data-slot=imported-from]").first().waitFor();
        await expectSettled(() => bar.count()).toBe(0);
      } finally {
        await page.close();
      }
    }, 120_000);

  /*
   * Regression: at 390 wide, "Imported from ChatGPT" beside a conversation's name cut the name to
   * "Stock L…". The name wins: in a narrow conversation the label is its icon alone, its words still
   * its accessible name and its tooltip, and the name is shown whole. Wide, the label is in words.
   */
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [PHONE, WIDE])
        test(`an imported conversation's name wins over where it came from, ${theme} at ${window.width}, in ${engine}`, async () => {
          const server = new FakeServer();
          server.conversations = [
            { ...IMPORTED_CONVERSATION, name: "Stock LangGraph" },
            OWN_CONVERSATION,
          ];
          const page = await open(
            `/channel/${IMPORTED_CONVERSATION.id}`,
            server,
            engine,
            theme,
            window,
          );
          try {
            const header = page.locator("[data-slot=conversation-header]");
            const name = header.locator("span[title='Stock LangGraph']");
            await name.getByText("Stock LangGraph").waitFor();
            const label = header.locator("[data-slot=imported-from]");
            await label.waitFor();
            await page.waitForLoadState("networkidle");
            await style(page);
            const drawn = await header.evaluate((element) => {
              const named = element.querySelector<HTMLElement>(
                "span[title='Stock LangGraph']",
              );
              const from = element.querySelector<HTMLElement>(
                "[data-slot=imported-from]",
              );
              const words = [...(from?.querySelectorAll("span") ?? [])].find(
                (span) => span.textContent === "Imported from ChatGPT",
              );
              return {
                nameCut: named ? named.scrollWidth > named.clientWidth : true,
                said: from?.textContent,
                tooltip: from?.title.startsWith("Imported from ChatGPT."),
                wordsShown: words
                  ? words.getBoundingClientRect().width > 2
                  : false,
                width: from?.getBoundingClientRect().width ?? 0,
              };
            });
            const narrow = window.width === PHONE.width;
            expect({
              nameCut: drawn.nameCut,
              said: drawn.said,
              tooltip: drawn.tooltip,
              wordsShown: drawn.wordsShown,
              iconOnly: drawn.width <= 24,
            }).toEqual({
              nameCut: false,
              said: "Imported from ChatGPT",
              tooltip: true,
              wordsShown: !narrow,
              iconOnly: narrow,
            });
            expect(await measured(page)).toEqual(FINE);
            await shoot(page, "conversation-name-wins", engine, theme, window);
          } finally {
            await page.close();
          }
        }, 120_000);

  /*
   * ChatGPT's export holds a project's conversations but not its name or instructions, so the
   * project's Bot came over without them. Its row on the import leads to the project prompt; the
   * project's answer, pasted, gives the Bot both. An answer that isn't one says why.
   */
  for (const engine of engines)
    test(`a project that came without its instructions takes them from its answer to the project prompt, in ${engine}`, async () => {
      const server = new FakeServer();
      server.imports = [importedWithProjects()];
      const page = await open(
        "/settings/imports/aim_0000000000000001",
        server,
        engine,
      );
      try {
        await heading(page, "From ChatGPT");
        const missing = page.locator("[data-project-instructions=missing]");
        await missing.waitFor();
        await expectSettled(() => missing.textContent()).toContain(
          "ChatGPT project: Cabinet quotes",
        );
        await expectSettled(() => missing.textContent()).toContain(
          "Add its name and instructions",
        );
        await shoot(page, "projects", engine);

        await missing.click();
        await heading(page, "ChatGPT project: Cabinet quotes");
        await expectSettled(() =>
          page.getByLabel("The project prompt").textContent(),
        ).toBe(PROJECT_PROMPT);
        await shoot(page, "project", engine);

        // Something that isn't the project's answer: the server's reason, and the Bot unchanged.
        const answer = page.getByLabel("Answer");
        const add = page.getByRole("button", {
          name: "Add name and instructions",
        });
        await answer.fill("Sure! Here's a summary of what we talked about.");
        await add.click();
        const said = page.getByRole("alert");
        await said.waitFor();
        await expectSettled(() => said.textContent()).toBe(
          "That answer doesn't have the project's instructions in it. Paste the prompt into a chat in the project, then paste its whole answer here.",
        );
        expect(
          server.find("aim_0000000000000001")?.summary?.projects?.[0]
            ?.instructions,
        ).toBe("missing");

        // The answer: sent whole, and the import says the project has them.
        await answer.fill(PROJECT_ANSWER);
        await add.click();
        await page.waitForURL(/\/settings\/imports\/aim_0000000000000001$/);
        expect(server.answers.map((one) => one.answer)).toEqual([
          "Sure! Here's a summary of what we talked about.",
          PROJECT_ANSWER,
        ]);
        expect(
          server.answers.every((one) => one.botId === "agt_cabinet_quotes"),
        ).toBe(true);
        const added = page.locator("[data-project-instructions=added]", {
          hasText: "Kitchen remodel",
        });
        await added.waitFor();
        await expectSettled(() =>
          page.locator("[data-project-instructions=missing]").count(),
        ).toBe(0);
        expect(
          server.unanswered.filter((one) => one.includes("import")),
        ).toEqual([]);
      } finally {
        await page.close();
      }
    }, 120_000);

  /*
   * Regression: a Claude Code sync from OpenBot Desktop said "You added claude-code-sync.zip (1 KB)
   * on Dec 8." The person added nothing, and that is the name Desktop gives its upload. It says that
   * OpenBot Desktop kept Claude Code in step, and when.
   */
  for (const engine of engines)
    test(`a sync from OpenBot Desktop says Desktop kept the tool in step, not a file the person added, in ${engine}`, async () => {
      const server = new FakeServer();
      server.imports = [desktopSync()];
      const page = await open(
        `/settings/imports/${DESKTOP_SYNC}`,
        server,
        engine,
      );
      try {
        await heading(page, "From Claude Code");
        await page
          .getByText(
            /^OpenBot Desktop kept Claude Code in step on Dec\s8 at \d{1,2}:\d{2}\s?[AP]M\.$/,
          )
          .waitFor();
        const html = await page.content();
        expect(html).not.toContain("claude-code-sync.zip");
        expect(html).not.toContain("You added");
        await shoot(page, "desktop-sync", engine);
      } finally {
        await page.close();
      }
    }, 120_000);

  /*
   * Regression: "Keys and tokens in your app settings stayed on your computer. Connect those apps
   * again here." showed on every Desktop sync, under Notes, even one that brought no apps, where
   * "here" had nothing to press. It is said only with the apps to connect again, next to their
   * Reconnect, and not at all when the import has none.
   */
  for (const engine of engines)
    test(`keys left on the computer are said only with the apps to connect again, in ${engine}`, async () => {
      const server = new FakeServer();
      server.imports = [
        desktopSync(),
        {
          ...desktopSync(),
          id: DESKTOP_SYNC_WITH_APPS,
          summary: {
            ...desktopSync().summary,
            apps: { added: 0, updated: 0, unchanged: 0, skipped: 1 },
            reconnect: [GITHUB_TO_RECONNECT],
          } as ImportSummary,
          reconnect: [GITHUB_TO_RECONNECT],
        },
      ];
      const page = await open(
        `/settings/imports/${DESKTOP_SYNC}`,
        server,
        engine,
      );
      try {
        await heading(page, "From Claude Code");
        await page.getByText("OpenBot Desktop kept Claude Code").waitFor();
        await expectSettled(() => page.getByText(SECRETS_KEPT).count()).toBe(0);
        await expectSettled(() =>
          page.locator("[data-note-code=secret-dropped]").count(),
        ).toBe(0);

        await page.goto(`${ORIGIN}/settings/imports/${DESKTOP_SYNC_WITH_APPS}`);
        await heading(page, "From Claude Code");
        const apps = page.locator("section", {
          has: page.getByRole("heading", { name: "Connectors to reconnect" }),
        });
        await apps.getByText(SECRETS_KEPT).waitFor();
        await expectSettled(() =>
          apps.getByText("Reconnect", { exact: true }).count(),
        ).toBe(1);
        await expectSettled(() =>
          page.locator("[data-note-code=secret-dropped]").count(),
        ).toBe(0);
        await expectSettled(() => page.getByText(SECRETS_KEPT).count()).toBe(1);
        await shoot(page, "desktop-sync-apps", engine);
      } finally {
        await page.close();
      }
    }, 120_000);

  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [WIDE, PHONE])
        test(`the screens fit and look like the app, ${theme} at ${window.width}, in ${engine}`, async () => {
          const server = new FakeServer();
          const base = {
            source: "chatgpt",
            sourceName: "ChatGPT",
            fileName: "chatgpt-export.zip",
            sizeBytes: 73400320,
            partBytes: 33554432,
            partCount: 3,
            maxFileBytes: MAX_FILE_BYTES,
            receivedParts: [1, 2, 3],
            createdAt: NOW,
          };
          server.imports = [
            {
              ...base,
              id: "aim_0000000000000003",
              status: "importing",
              progress: {
                stage: "conversations",
                conversations: 412,
                conversationsTotal: 1280,
              },
            },
            {
              ...base,
              id: "aim_0000000000000002",
              status: "failed",
              error:
                "OpenBot couldn't read part of this file. Try again to carry on from there.",
              createdAt: "2026-11-30T10:00:00.000Z",
            },
            {
              ...base,
              id: "aim_0000000000000001",
              status: "imported",
              summary: SUMMARY,
              reconnect: [],
              createdAt: "2026-11-02T10:00:00.000Z",
            },
            {
              ...importedWithProjects(),
              id: "aim_0000000000000004",
              createdAt: "2026-10-02T10:00:00.000Z",
            },
          ];
          const screens: [string, string, string][] = [
            ["list", "/settings/import", "Import"],
            ["chatgpt", "/settings/import/chatgpt", "Import from ChatGPT"],
            // Every other source the import screen lists, each on its own screen.
            ["claude", "/settings/import/claude", "Import from Claude"],
            ["grok", "/settings/import/grok", "Import from Grok"],
            ["grok-bot", "/settings/import/grok-bot", "Import from Grok Bot"],
            [
              "memory-prompt",
              "/settings/import/memory-prompt",
              "Import memory from another assistant",
            ],
            [
              "importing",
              "/settings/imports/aim_0000000000000003",
              "From ChatGPT",
            ],
            [
              "failed",
              "/settings/imports/aim_0000000000000002",
              "From ChatGPT",
            ],
            [
              "summary",
              "/settings/imports/aim_0000000000000001",
              "From ChatGPT",
            ],
            [
              "projects",
              "/settings/imports/aim_0000000000000004",
              "From ChatGPT",
            ],
            [
              "project",
              "/settings/imports/aim_0000000000000004/projects/agt_cabinet_quotes",
              "ChatGPT project: Cabinet quotes",
            ],
          ];
          for (const [screen, where, title] of screens) {
            const page = await open(where, server, engine, theme, window);
            try {
              await heading(page, title);
              // Every read the screen makes has come back before it is measured.
              await page.waitForLoadState("networkidle");
              expect({ screen, ...(await measured(page)) }).toEqual({
                screen,
                ...FINE,
              });
              /*
               * Regression: the prompt sat in a box of fixed height that cut its last visible line
               * in half ("END OF INSTRUCTIONS" clipped). A prompt to copy is shown whole, every
               * line, nothing hidden behind a scroll.
               */
              if (screen === "project" || screen === "memory-prompt") {
                const prompt = page.getByLabel(
                  screen === "project"
                    ? "The project prompt"
                    : "The memory prompt",
                );
                const fit = await prompt.evaluate((element) => {
                  // The box that holds the words: the block's own, or the old field itself.
                  const box = element.querySelector("pre") ?? element;
                  return {
                    hidden: box.scrollHeight - box.clientHeight,
                    wide: box.scrollWidth - box.clientWidth,
                    text:
                      box instanceof HTMLTextAreaElement
                        ? box.value
                        : box.textContent,
                  };
                });
                expect({ screen, hidden: fit.hidden, wide: fit.wide }).toEqual({
                  screen,
                  hidden: 0,
                  wide: 0,
                });
                expect(fit.text).toBe(
                  screen === "project" ? PROJECT_PROMPT : MEMORY_PROMPT,
                );
              }
              await shoot(page, `look-${screen}`, engine, theme, window);
            } finally {
              await page.close();
            }
          }
        }, 180_000);
});
