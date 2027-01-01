/**
 * A conversation is unread on the phone in every list that shows it, or in none, by the rule every app keeps
 * (shared/unread.ts, the phone's copy in src/shared-copy/unread.ts), driven for real: the generated client, the
 * phone's one query cache, the Chats list and a Bot's chats a page at a time, a search's matches, the socket's
 * activity handler and the conversation screen's read, against a stand-in OpenBot that records what reaches it.
 *
 * FOUND IN THE PRODUCT (2026-12-16), after the web app's Bots panel kept a Bot bold that opening its conversation
 * never cleared: on the phone the Chats list kept a conversation bold after it was opened, until something else made
 * it read the list again (the server says nothing on the socket about a read); a search's matches never learned that
 * a Bot had answered; and the phone's own rule left out who spoke last, so a conversation the person had just written
 * in from their computer read as unread on the phone.
 *
 *   cd mobile && bun test ./tests/with-packages/unread.check.ts
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { InfiniteQueryObserver } from "@tanstack/react-query";
import appConfig from "../../app.config";

type Row = {
  id: string;
  name: string;
  botIds: string[];
  threadId: string;
  active: boolean;
  lastMessageAt: string | null;
  summary: string | null;
  opening: string | null;
  lastMessage: string | null;
  lastMessageBotId: string | null;
  lastMessagePersonId?: string | null;
  createdAt: string;
  pinned: boolean;
  lastReadAt: string | null;
  unreadMentions?: number;
  canRename: boolean;
  task: null;
  work: never[];
};

const BASE = Date.UTC(2026, 11, 16, 9);
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();

/** A conversation with Ada, its last message read. */
const chat = (id: string, name: string, minutes: number): Row => ({
  id,
  name,
  botIds: ["ada"],
  threadId: `t-${id}`,
  active: true,
  lastMessageAt: at(minutes),
  summary: null,
  opening: null,
  lastMessage: `${name}, done.`,
  lastMessageBotId: "ada",
  createdAt: at(minutes - 5),
  pinned: false,
  lastReadAt: at(minutes),
  canRename: true,
  task: null,
  work: [],
});

let rows: Row[] = [];
/** What reached the stand-in, as `METHOD path`. */
const seen: string[] = [];

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          {
            id: "org_work",
            slug: "work",
            name: "Work",
            role: "member",
            active: true,
          },
        ],
        canCreate: false,
        nextCursor: null,
      });
    const inOrg = /^\/api\/v2\/organizations\/org_work(\/.*)$/.exec(
      url.pathname,
    );
    if (!inOrg) return Response.json({ detail: "Not found." }, { status: 404 });
    const path = inOrg[1] as string;
    seen.push(`${request.method} ${path}`);
    const read = /^\/conversations\/([^/]+)\/mark-read$/.exec(path)?.[1];
    if (read && request.method === "POST") {
      // As the server writes it: the later of now and the conversation's last message, and no mentions left unread.
      rows = rows.map((row) =>
        row.id === read
          ? {
              ...row,
              unreadMentions: 0,
              lastReadAt:
                row.lastMessageAt &&
                row.lastMessageAt > new Date().toISOString()
                  ? row.lastMessageAt
                  : new Date().toISOString(),
            }
          : row,
      );
      return new Response(null, { status: 204 });
    }
    if (path === "/conversations") {
      const q = url.searchParams.get("q")?.toLowerCase();
      const botId = url.searchParams.get("botId");
      const listed = rows
        .filter((row) => !q || row.name.toLowerCase().includes(q))
        .filter((row) => !botId || row.botIds.includes(botId))
        .sort((a, b) =>
          (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? ""),
        );
      return Response.json({ conversations: listed, nextCursor: null });
    }
    const one = /^\/conversations\/([^/]+)$/.exec(path)?.[1];
    if (one) {
      const found = rows.find((row) => row.id === one);
      return found
        ? Response.json({ conversation: found })
        : Response.json({ detail: "Not found." }, { status: 404 });
    }
    return Response.json({ detail: "Not found." }, { status: 404 });
  },
});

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

const { setSignedInPerson } = await import("../../src/api");
const { queries } = await import("../../src/queries");
const { queryClient } = await import("../../src/query-client");
const { NewestPages } = await import("../../src/newest-pages");
const { pagesOptions } = await import("../../src/load-pages");
const { heardActivity } = await import("../../src/conversation-activity");
const { readMessage } = await import("../../src/conversation-events");
const { readConversation } = await import("../../src/conversation-read");
// The rule the Chats list draws each row by (app/(tabs)/(conversations)/index.tsx).
const { mentionsUnread, unseen } = await import("../../src/shared-copy/unread");

type Summary = Parameters<typeof unseen>[0] & { id: string };

/** Wait for `ready`, as a screen waits for its answer: a few milliseconds at a time, for at most two seconds. */
async function until(ready: () => boolean) {
  for (let tries = 0; tries < 400 && !ready(); tries++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  if (!ready()) throw new Error("never ready");
}

/** The phone's three lists of conversations, each with a screen open on it. */
async function lists(search: string) {
  const chats = new NewestPages(queryClient, queries.conversationPages());
  const adas = new NewestPages(queryClient, queries.conversationPages("ada"));
  const found = new InfiniteQueryObserver(
    queryClient,
    pagesOptions(queries.conversationSearch(search)),
  );
  const closes = [
    chats.subscribe(() => {}),
    adas.subscribe(() => {}),
    found.subscribe(() => {}),
  ];
  await until(
    () =>
      chats.getSnapshot().items !== undefined &&
      adas.getSnapshot().items !== undefined &&
      found.getCurrentResult().data !== undefined,
  );
  const row = (items: readonly unknown[] | undefined, id: string) =>
    (items as Summary[] | undefined)?.find((item) => item.id === id);
  /** Whether `id` is unread in each list, by the rule the Chats list draws it by. */
  const unread = (id: string) => {
    const each = {
      chats: row(chats.getSnapshot().items, id),
      bot: row(adas.getSnapshot().items, id),
      search: row(
        found.getCurrentResult().data?.pages.flatMap((page) => page.items),
        id,
      ),
    };
    return {
      chats: each.chats ? unseen(each.chats) : undefined,
      bot: each.bot ? unseen(each.bot) : undefined,
      search: each.search ? unseen(each.search) : undefined,
    };
  };
  /** The mention count each list draws on `id`, by the rule the rows draw it by. */
  const mentions = (id: string) => {
    const chatsRow = row(chats.getSnapshot().items, id);
    const botRow = row(adas.getSnapshot().items, id);
    const searchRow = row(
      found.getCurrentResult().data?.pages.flatMap((page) => page.items),
      id,
    );
    return {
      chats: chatsRow ? mentionsUnread(chatsRow) : undefined,
      bot: botRow ? mentionsUnread(botRow) : undefined,
      search: searchRow ? mentionsUnread(searchRow) : undefined,
    };
  };
  return {
    unread,
    mentions,
    close: () => {
      for (const close of closes) close();
    },
  };
}

/**
 * The socket's message for a conversation's new last message, as the server sends it, read as the phone reads it: by
 * a Bot, by the signed-in person (`by` null), or by another person in a shared conversation (`person`), whom the
 * server names to everybody but them.
 */
function said(id: string, by: string | null, person: string | null = null) {
  const row = rows.find((each) => each.id === id);
  if (!row) throw new Error(`no conversation ${id}`);
  const now = at(30);
  rows = rows.map((each) =>
    each.id === id
      ? {
          ...each,
          lastMessageAt: now,
          lastMessage: by ? "Here is what changed." : "Thanks, on it.",
          lastMessageBotId: by,
          lastMessagePersonId: person,
        }
      : each,
  );
  const read = readMessage(
    JSON.stringify({
      channelId: id,
      organizationId: "org_work",
      lastMessage: by ? "Here is what changed." : "Thanks, on it.",
      lastMessageAt: now,
      lastMessageAgentId: by,
      lastMessagePersonId: person,
    }),
  );
  if (read?.kind !== "activity") throw new Error("not read as activity");
  return read.activity;
}

beforeEach(() => {
  seen.length = 0;
  queryClient.clear();
  setSignedInPerson("ada");
  rows = [chat("brief", "Budget brief", 10), chat("notes", "Budget notes", 5)];
});
afterAll(() => {
  server.stop(true);
});

test("a Bot's new answer makes the conversation unread in Chats, its Bot's chats and a search; opening it clears every one before any list is read again", async () => {
  const { unread, close } = await lists("budget");
  expect(unread("brief")).toEqual({ chats: false, bot: false, search: false });

  heardActivity(said("brief", "ada"));
  await until(() => unread("brief").chats === true);
  await until(() => unread("brief").bot === true);
  expect(unread("brief")).toEqual({ chats: true, bot: true, search: true });
  expect(unread("notes")).toEqual({ chats: false, bot: false, search: false });

  // The conversation screen reads it; the lists are not read again (the server says nothing about a read).
  seen.length = 0;
  const reading = readConversation("brief");
  expect(unread("brief")).toEqual({ chats: false, bot: false, search: false });
  await reading;
  expect(seen).toEqual(["POST /conversations/brief/mark-read"]);

  // And read again from the server, it stays read.
  await queryClient.refetchQueries();
  expect(unread("brief")).toEqual({ chats: false, bot: false, search: false });
  close();
});

test("the person's own message, written from another device, is never unread on the phone", async () => {
  const { unread, close } = await lists("budget");
  heardActivity(said("notes", null));
  await until(
    () =>
      rows.find((row) => row.id === "notes")?.lastMessageAt === at(30) &&
      unread("notes").chats !== undefined,
  );
  // Wait for the newest pages to have been read again with it, past the phone's 250ms.
  await new Promise((resolve) => setTimeout(resolve, 400));
  await until(() => unread("notes").chats !== undefined);
  expect(unread("notes")).toEqual({ chats: false, bot: false, search: false });
  close();
});

test("another person's message in a shared conversation makes it unread in every list, as a Bot's does", async () => {
  const { unread, close } = await lists("budget");
  heardActivity(said("notes", null, "user-ben"));
  await until(() => unread("notes").chats === true);
  await until(() => unread("notes").bot === true);
  expect(unread("notes")).toEqual({ chats: true, bot: true, search: true });

  const reading = readConversation("notes");
  expect(unread("notes")).toEqual({ chats: false, bot: false, search: false });
  await reading;
  close();
});

test("a conversation read clears its mention count in every list, and a later message with no mention doesn't bring the old count back", async () => {
  rows = rows.map((row) =>
    row.id === "brief" ? { ...row, lastReadAt: at(1), unreadMentions: 2 } : row,
  );
  const { unread, mentions, close } = await lists("budget");
  expect(mentions("brief")).toEqual({ chats: 2, bot: 2, search: 2 });

  // Read at minute 20, on the test's clock, so the message at minute 30 below comes after it.
  const reading = readConversation("brief", at(20));
  expect(mentions("brief")).toEqual({ chats: 0, bot: 0, search: 0 });
  await reading;

  // A colleague's message that names nobody. A search's matches are written in place as the phone hears it, with no
  // read from the server (conversation-activity.ts), so it's there an old count would come back: unread again, but
  // with no count. (The other lists are read again from the stand-in, which stamps a read with the real clock.)
  heardActivity(said("brief", null, "user-ben"));
  await until(() => unread("brief").search === true);
  expect(mentions("brief")).toEqual({ chats: 0, bot: 0, search: 0 });
  close();
});
