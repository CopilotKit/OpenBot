/**
 * A message sent from Home's message box, with files and with Bots tagged, is the same message in the picked Bot's main
 * chat: driven for real through the phone's own send (src/home-send.ts, the main chat's src/main-chat/api.ts and
 * src/hold-files.ts), against a stand-in OpenBot that holds files for the next message in a conversation, as the
 * server does (uploadConversationAttachment), and sends what it holds there with the message.
 *
 * Also the class it found in the chat: a message tagging Bots in a main chat starts a subthread and goes there, and
 * the files held for it in the main chat stayed behind, to ride on the next message there. Files go where the message
 * goes.
 *
 *   cd mobile && bun test ./tests/with-packages/home-box.check.ts
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import appConfig from "../../app.config";

type Conversation = {
  id: string;
  name: string;
  botIds: string[];
  threadId: string;
  active: boolean;
  lastMessageAt: string | null;
  originConversationId?: string;
  driver?: "person" | "bot";
};
type Sent = {
  conversationId: string;
  id: string;
  text: string;
  botId?: string;
  files: string[];
};

let conversations: Conversation[] = [];
/** The files the stand-in holds for the next message, by conversation: id and name. */
let held: Map<string, { id: string; name: string }[]> = new Map();
let sent: Sent[] = [];
/** The subthread each Idempotency-Key started, as the server keeps it. */
let started: Map<string, string> = new Map();
let failNextSend = false;
let nextId = 0;
const fresh = (kind: string) => `${kind}_${++nextId}`;

const conversation = (
  id: string,
  botIds: string[],
  more: Partial<Conversation> = {},
): Conversation => ({
  id,
  name: "Chat",
  botIds,
  threadId: `t-${id}`,
  active: true,
  lastMessageAt: null,
  ...more,
});

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          { id: "org_work", slug: "work", name: "Work", role: "member" },
        ],
        canCreate: false,
        nextCursor: null,
      });
    const path = /^\/api\/v2\/organizations\/org_work(\/.*)$/.exec(
      url.pathname,
    )?.[1];
    if (!path) return Response.json({ detail: "Not found." }, { status: 404 });
    const post = request.method === "POST";

    const mainOf = /^\/bots\/([^/]+)\/main-conversation$/.exec(path)?.[1];
    if (mainOf && post) {
      const found = conversations.find((one) => one.id === `main-${mainOf}`);
      if (found) return Response.json({ conversation: found, created: false });
      const made = conversation(`main-${mainOf}`, [mainOf]);
      conversations.push(made);
      return Response.json({ conversation: made, created: true });
    }
    if (path === "/conversations" && post) {
      const { botIds } = (await request.json()) as { botIds: string[] };
      const made = conversation(fresh("chat"), botIds);
      conversations.push(made);
      return Response.json({ conversation: made }, { status: 201 });
    }
    const subthreadOf = /^\/conversations\/([^/]+)\/subthreads$/.exec(
      path,
    )?.[1];
    if (subthreadOf && post) {
      const main = conversations.find((one) => one.id === subthreadOf);
      if (!main?.id.startsWith("main-"))
        return Response.json(
          { code: "NOT_A_MAIN_CONVERSATION" },
          { status: 409 },
        );
      const key = request.headers.get("Idempotency-Key") ?? "";
      const again = started.get(key);
      if (again)
        return Response.json(
          { conversation: conversations.find((one) => one.id === again) },
          { status: 201 },
        );
      const body = (await request.json().catch(() => ({}))) as {
        botIds?: string[];
      };
      const made = conversation(
        fresh("subthread"),
        [...new Set([...main.botIds, ...(body.botIds ?? [])])],
        { originConversationId: main.id, driver: "person" },
      );
      conversations.push(made);
      started.set(key, made.id);
      return Response.json({ conversation: made }, { status: 201 });
    }
    const uploadTo = /^\/conversations\/([^/]+)\/attachments$/.exec(path)?.[1];
    if (uploadTo && post) {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof Blob) || file.size === 0)
        return Response.json({ detail: "Empty file." }, { status: 400 });
      const id = fresh("attachment");
      const name = (file as File).name || "file";
      held.set(uploadTo, [...(held.get(uploadTo) ?? []), { id, name }]);
      return Response.json({ id, name }, { status: 201 });
    }
    const removed = /^\/attachments\/([^/]+)$/.exec(path)?.[1];
    if (removed && request.method === "DELETE") {
      for (const [at, files] of held)
        held.set(
          at,
          files.filter((one) => one.id !== removed),
        );
      return new Response(null, { status: 204 });
    }
    const sendTo = /^\/conversations\/([^/]+)\/messages$/.exec(path)?.[1];
    if (sendTo && post) {
      if (failNextSend) {
        failNextSend = false;
        return Response.json({ detail: "Try again." }, { status: 503 });
      }
      const body = (await request.json()) as {
        id: string;
        text: string;
        botId?: string;
      };
      // The files held for the next message here go with it (attachmentsSentWithMessage).
      sent.push({
        conversationId: sendTo,
        id: body.id,
        text: body.text,
        ...(body.botId ? { botId: body.botId } : {}),
        files: (held.get(sendTo) ?? []).map((one) => one.name),
      });
      held.set(sendTo, []);
      return Response.json({ id: body.id }, { status: 202 });
    }
    return Response.json({ detail: "Not found." }, { status: 404 });
  },
});

/** expo-file-system's File: the file at a `file://` address, a Blob named for it, sent in a form under its name. */
class PhoneFile extends File {
  constructor(uri: string) {
    const path = new URL(uri).pathname;
    super([readFileSync(path)], basename(path));
  }
}

mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
  authClient: {
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
  },
  renewHostedSignIn: async () => {},
  organizationStore: {
    read: async () => null,
    write: async () => {},
    forget: async () => {},
  },
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));
mock.module("expo-file-system", () => ({ File: PhoneFile }));

const { setSignedInPerson } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const { sendFromHome } = await import("../../src/home-send");
const { sendTagged, openMainChat, sendNewSubthread } = await import(
  "../../src/main-chat/api"
);
const { holdFilesIn } = await import("../../src/hold-files");
type HeldFile = import("../../src/hold-files").HeldFile;

const folder = mkdtempSync(join(tmpdir(), "home-box-"));
/** A file picked on the phone, at its own address there. */
function picked(name: string, image = false): HeldFile {
  const path = join(folder, name);
  writeFileSync(path, `the contents of ${name}`);
  return { key: `${name}#1`, uri: pathToFileURL(path).href, name, image };
}

beforeEach(() => {
  queryClient.clear();
  setSignedInPerson("ada");
  conversations = [];
  held = new Map();
  sent = [];
  started = new Map();
  failNextSend = false;
});
afterAll(() => {
  server.stop(true);
  rmSync(folder, { recursive: true, force: true });
});

test("a file sent from Home goes with the message to the Bot's main chat", async () => {
  const id = crypto.randomUUID();
  const went = await sendFromHome({
    botId: "growth",
    text: "Summarise this",
    id,
    mainConversations: true,
    files: [picked("q3-report.pdf")],
  });
  expect(went).toBe("main-growth");
  expect(sent).toEqual([
    {
      conversationId: "main-growth",
      id,
      text: "Summarise this",
      botId: "growth",
      files: ["q3-report.pdf"],
    },
  ]);
});

/*
 * FOUND IN THE END-TO-END RUN: a tag started a subthread with the tagged Bot and took the person there, where only
 * that Bot answered. A tag is a Bot the main chat's own Bot works with: the message goes to the main chat, to its Bot.
 */
test("Bots tagged on Home go with the message into the Bot's main chat, to that Bot, and start no subthread", async () => {
  const id = crypto.randomUUID();
  const went = await sendFromHome({
    botId: "growth",
    text: "Work with @Sales to plan the launch",
    id,
    mainConversations: true,
    // The picked Bot is never a tag; the main chat's rule drops it.
    tagged: ["sales", "growth"],
    files: [picked("brief.png", true)],
    startKey: "start-1",
  });
  expect(went).toBe("main-growth");
  expect(conversations.some((one) => one.originConversationId)).toBe(false);
  // The main chat's Bot answers, not the tagged one.
  expect(sent).toEqual([
    {
      conversationId: "main-growth",
      id,
      text: "Work with @Sales to plan the launch",
      files: ["brief.png"],
    },
  ]);
});

test("a try again after a dropped send is the same message, in the same chat, with its file uploaded once", async () => {
  const id = crypto.randomUUID();
  let files = [picked("notes.txt")];
  const send = () =>
    sendFromHome({
      botId: "growth",
      text: "Check these notes",
      id,
      mainConversations: true,
      tagged: ["sales", "finance"],
      files,
      startKey: "start-2",
      onHeld: (now) => {
        files = now;
      },
    });
  failNextSend = true;
  await expect(send()).rejects.toThrow();
  const first = files[0]?.held;
  expect(first).toBeDefined();
  const went = await send();
  expect(went).toBe("main-growth");
  expect(conversations.filter((one) => one.originConversationId)).toHaveLength(
    0,
  );
  expect(files[0]?.held).toEqual(first);
  // The main chat's Bot answers: the message names none of the tagged Bots.
  expect(sent).toEqual([
    {
      conversationId: went,
      id,
      text: "Check these notes",
      files: ["notes.txt"],
    },
  ]);
});

test("without main chats, Home's message and its file go to the conversation New chat opens, and a tag starts nothing", async () => {
  const id = crypto.randomUUID();
  let made: string | undefined;
  const went = await sendFromHome({
    botId: "growth",
    text: "Hello",
    id,
    mainConversations: false,
    tagged: ["sales"],
    files: [picked("hello.txt")],
    onMade: (one) => {
      made = one;
    },
  });
  expect(made).toBe(went);
  expect(conversations.map((one) => one.botIds)).toEqual([["growth"]]);
  expect(conversations.some((one) => one.originConversationId)).toBe(false);
  expect(sent).toEqual([
    {
      conversationId: went,
      id,
      text: "Hello",
      botId: "growth",
      files: ["hello.txt"],
    },
  ]);
});

test("in a main chat, a message tagging Bots takes the files held there to the subthread it starts", async () => {
  const main = await openMainChat("growth");
  // Picked in the chat: uploaded at once, and held in the main chat.
  const files = await holdFilesIn(main.id, [picked("deck.pdf")]);
  expect(held.get(main.id)?.map((one) => one.name)).toEqual(["deck.pdf"]);

  const went = await sendTagged({
    scope: { action: "new-subthread", botIds: ["sales"] },
    conversationId: main.id,
    members: main.botIds,
    text: "Review the deck",
    files,
  });
  expect(went).not.toBe(main.id);
  expect(
    sent.map(({ conversationId, files: carried }) => ({
      conversationId,
      carried,
    })),
  ).toEqual([{ conversationId: went, carried: ["deck.pdf"] }]);
  // Let go in the main chat: its next message carries nothing it didn't pick.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(held.get(main.id)).toEqual([]);
});

/*
 * New subthread opens a blank subthread and makes it on the first send, as the web app's does (a blank chat made when
 * its first message is sent). It used to start an empty subthread on the server the moment New subthread was pressed,
 * so one pressed and left stayed in the Subthreads list with nothing in it.
 */
test("a new subthread is made only by its first message: one subthread from the Bot's main chat, with the message to its Bot", async () => {
  const id = crypto.randomUUID();
  const went = await sendNewSubthread({
    botId: "growth",
    text: "Draft the launch post",
    id,
    startKey: "blank-1",
  });
  const subthreads = conversations.filter((one) => one.originConversationId);
  expect(subthreads.map((one) => one.id)).toEqual([went]);
  expect(subthreads[0]?.originConversationId).toBe("main-growth");
  expect(sent).toEqual([
    {
      conversationId: went,
      id,
      text: "Draft the launch post",
      botId: "growth",
      files: [],
    },
  ]);
});

test("a try again after a dropped first send is the same message in the same new subthread", async () => {
  const main = await openMainChat("growth");
  const id = crypto.randomUUID();
  const send = () =>
    sendNewSubthread({
      botId: "growth",
      mainId: main.id,
      text: "Hello",
      id,
      startKey: "blank-2",
    });
  failNextSend = true;
  await expect(send()).rejects.toThrow();
  const went = await send();
  expect(conversations.filter((one) => one.originConversationId)).toHaveLength(
    1,
  );
  expect(sent.map((one) => [one.conversationId, one.id])).toEqual([[went, id]]);
});
