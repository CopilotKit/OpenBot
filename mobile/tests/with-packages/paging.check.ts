/**
 * The phone's long lists, after the pagination audit (2026-12-06): each driven for real (the generated client, the
 * mutator, the phone's one query cache, the socket's activity handler) against a stand-in OpenBot that holds a long
 * history and records every request that reaches it.
 *
 * - Chats: search asks the server, which finds a chat far older than any page the phone has read.
 * - A Bot's chats: 50 at a time, older pages as asked; a message reads the newest page again, and only that.
 * - Reaching you: the newest page of the Bot's chats, not every one of 5,000; a message in a chat it has reads nothing.
 * - Memory: a change is written into what is held, not read again page by page.
 * - Connections: a directory search reads one page, not all of them.
 * - Teams: found by name a page at a time, on a server with the search and one from before it.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { InfiniteQueryObserver } from "@tanstack/react-query";
import appConfig from "../../app.config";

type Seen = { path: string; query: URLSearchParams };
const seen: Seen[] = [];

const at = (index: number) =>
  new Date(Date.UTC(2026, 11, 6, 9) - index * 60_000).toISOString();
const chat = (n: number, name = `Chat ${n}`) => ({
  id: `c${n}`,
  name,
  botIds: ["ada"],
  threadId: `t${n}`,
  active: true,
  lastMessageAt: at(5_000 - n),
  summary: null,
  opening: null,
  lastMessage: `Said in ${n}`,
  lastMessageBotId: null,
  createdAt: at(5_000 - n),
  pinned: false,
  lastReadAt: null,
  canRename: true,
  task: null,
  work: [],
});
/** The person's chats, newest first: 5,000 with Ada, one far down named for what will be searched. */
const history = () =>
  Array.from({ length: 5_000 }, (_, index) => {
    const n = 5_000 - index;
    return chat(n, n === 230 ? "Quarterly budget review" : `Chat ${n}`);
  });
let roster = history();
/** A chat started since the phone read the list. */
const started = (id: string, n: number) => ({ ...chat(n, id), id });
const memory = (n: number) => ({
  id: `m${n}`,
  content: `Fact ${n}`,
  enabled: true,
  formedBy: "person",
  reviewState: "confirmed",
});
const MEMORIES = Array.from({ length: 150 }, (_, index) => memory(150 - index));
const DIRECTORY = Array.from({ length: 120 }, (_, index) => ({
  id: `directory:git-${index}`,
  source: "directory",
  title: `Git tool ${index}`,
  appId: null,
}));
const TEAMS = Array.from({ length: 130 }, (_, index) => ({
  id: `team${index}`,
  name: index % 10 === 0 ? `Sales ${index}` : `Team ${index}`,
}));
/** Whether the stand-in knows listTeams' `search`, or answers every team as a server from before it. */
let knowsTeamSearch = true;

const problem = (status: number, code: string) =>
  Response.json(
    { detail: "Refused.", code, status },
    { status, headers: { "content-type": "application/problem+json" } },
  );

/** Pages `all` as the API does: `limit` at a time from `cursor` (an offset here), nextCursor null at the end. */
const paged = <T>(all: readonly T[], query: URLSearchParams) => {
  const from = Number(query.get("cursor") ?? 0);
  const limit = Number(query.get("limit") ?? 50);
  return {
    items: all.slice(from, from + limit),
    nextCursor: from + limit < all.length ? String(from + limit) : null,
  };
};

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
    if (!inOrg) return problem(404, "NOT_FOUND");
    const path = inOrg[1] as string;
    const query = url.searchParams;
    seen.push({ path, query });
    if (path === "/conversations") {
      const q = query.get("q");
      const botId = query.get("botId");
      const listed = q
        ? roster.filter((each) =>
            each.name.toLowerCase().includes(q.toLowerCase()),
          )
        : botId
          ? roster.filter((each) => each.botIds.includes(botId))
          : roster;
      const { items, nextCursor } = paged(listed, query);
      return Response.json({ conversations: items, nextCursor });
    }
    const one = /^\/conversations\/([^/]+)$/.exec(path);
    if (one) {
      const found = roster.find((each) => each.id === one[1]);
      return found
        ? Response.json({ conversation: found })
        : problem(404, "CONVERSATION_NOT_FOUND");
    }
    if (path === "/people/me/memories" && request.method === "GET") {
      const { items, nextCursor } = paged(MEMORIES, query);
      return Response.json({ memories: items, nextCursor });
    }
    if (path === "/app-directory") {
      const search = (query.get("search") ?? "").toLowerCase();
      const { items, nextCursor } = paged(
        DIRECTORY.filter((each) => each.title.toLowerCase().includes(search)),
        query,
      );
      return Response.json({ entries: items, nextCursor, total: 120 });
    }
    if (path === "/teams") {
      const search = query.get("search");
      const listed =
        knowsTeamSearch && search
          ? TEAMS.filter((each) =>
              each.name.toLowerCase().includes(search.toLowerCase()),
            )
          : TEAMS;
      const { items, nextCursor } = paged(listed, query);
      return Response.json({ teams: items, nextCursor });
    }
    return problem(404, "NOT_FOUND");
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

const { setSignedInPerson, ME, ORGANIZATION_ID } = await import(
  "../../src/api"
);
const { queries } = await import("../../src/queries");
const { queryClient, writePinned } = await import("../../src/query-client");
const { NewestPages } = await import("../../src/newest-pages");
const { pagesOptions } = await import("../../src/load-pages");
const { heardActivity } = await import("../../src/conversation-activity");
const { directorySearch } = await import("../../src/directory-search");
const { teamsFound } = await import("../../src/teams");
const { listMemories } = await import("../../src/api/generated/memory/memory");

/** What reached the server, as `path?query`. */
const asked = () =>
  seen.map(({ path, query }) => (query.size ? `${path}?${query}` : path));

/** Wait for `ready`, as a screen waits for its answer: a few milliseconds at a time, for at most two seconds. */
async function until(ready: () => boolean) {
  for (let tries = 0; tries < 400 && !ready(); tries++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  if (!ready()) throw new Error("never ready");
}

/** Past the 250ms the phone waits to read changes that come close together as one (src/query-client.ts). */
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

/** A list a screen shows a page at a time, newest first, with that screen open on it. */
async function open<T>(list: InstanceType<typeof NewestPages<T>>) {
  const close = list.subscribe(() => {});
  await until(() => list.getSnapshot().items !== undefined);
  return close;
}

beforeEach(() => {
  seen.length = 0;
  knowsTeamSearch = true;
  queryClient.clear();
  setSignedInPerson("ada");
  roster = history();
});
afterAll(() => {
  server.stop(true);
});

describe("Chats: search", () => {
  test("asks the server for 20 matches from the whole history, and finds a chat far older than any page read", async () => {
    const search = queries.conversationSearch("  budget ");
    const observer = new InfiniteQueryObserver(
      queryClient,
      pagesOptions(search),
    );
    const stop = observer.subscribe(() => {});
    await until(() => observer.getCurrentResult().data !== undefined);
    expect(asked()).toEqual(["/conversations?q=budget&limit=20"]);
    expect(
      observer.getCurrentResult().data?.pages.flatMap((page) => page.items),
    ).toEqual([expect.objectContaining({ id: "c230" })]);
    stop();
  });

  test("more matches are read a page at a time, only as the person scrolls to them", async () => {
    const search = queries.conversationSearch("Chat 1");
    const observer = new InfiniteQueryObserver(
      queryClient,
      pagesOptions(search),
    );
    const stop = observer.subscribe(() => {});
    await until(() => observer.getCurrentResult().data !== undefined);
    expect(observer.getCurrentResult().hasNextPage).toBe(true);
    await observer.fetchNextPage();
    expect(asked()).toEqual([
      "/conversations?q=Chat+1&limit=20",
      "/conversations?q=Chat+1&limit=20&cursor=20",
    ]);
    stop();
  });

  test("a message in a chat among the matches is written into them, and nothing is read again", async () => {
    const search = queries.conversationSearch("budget");
    const observer = new InfiniteQueryObserver(
      queryClient,
      pagesOptions(search),
    );
    const stop = observer.subscribe(() => {});
    await until(() => observer.getCurrentResult().data !== undefined);
    seen.length = 0;
    heardActivity({
      channelId: "c230",
      lastMessage: "Budget signed off",
      lastMessageAt: "2026-12-06T10:00:00.000Z",
    });
    await settle();
    expect(asked()).toEqual([]);
    expect(observer.getCurrentResult().data?.pages[0]?.items[0]).toMatchObject({
      id: "c230",
      lastMessage: "Budget signed off",
      lastMessageAt: "2026-12-06T10:00:00.000Z",
    });
    stop();
  });

  test("a chat pinned from the matches shows pinned in them at once, before they are read again", async () => {
    const search = queries.conversationSearch("budget");
    const observer = new InfiniteQueryObserver(
      queryClient,
      pagesOptions(search),
    );
    const stop = observer.subscribe(() => {});
    await until(() => observer.getCurrentResult().data !== undefined);
    seen.length = 0;
    writePinned(["conversations", "search"], "c230", true);
    expect(asked()).toEqual([]);
    expect(observer.getCurrentResult().data?.pages[0]?.items[0]).toMatchObject({
      id: "c230",
      pinned: true,
    });
    // A chat the matches don't have leaves them as they are.
    const before = observer.getCurrentResult().data;
    writePinned(["conversations", "search"], "c1", true);
    expect(observer.getCurrentResult().data).toBe(before);
    stop();
  });
});

describe("a Bot's chats, 50 at a time", () => {
  test("opens on the newest 50; Older chats reads the next 50; a message reads the newest 50 again, never the older pages", async () => {
    const list = new NewestPages(queryClient, queries.conversationPages("ada"));
    const close = await open(list);
    expect(asked()).toEqual(["/conversations?limit=50&botId=ada"]);
    expect(list.getSnapshot()).toMatchObject({ more: true });

    await list.loadMore();
    await list.loadMore();
    expect(asked()).toEqual([
      "/conversations?limit=50&botId=ada",
      "/conversations?limit=50&cursor=50&botId=ada",
      "/conversations?limit=50&cursor=100&botId=ada",
    ]);
    expect(list.getSnapshot().items).toHaveLength(150);

    // Two new chats push c4951 and c4952 off the newest page, onto the older ones already read.
    roster = [started("new2", 5_002), started("new1", 5_001), ...roster];
    seen.length = 0;
    heardActivity({ channelId: "new2" });
    await settle();
    expect(asked()).toEqual(["/conversations?limit=50&botId=ada"]);
    const ids = list.getSnapshot().items?.map((each) => each.id) ?? [];
    // Every chat once, in order, nothing lost between the newest page and the older ones.
    expect(ids).toHaveLength(152);
    expect(new Set(ids).size).toBe(152);
    expect(ids.slice(0, 3)).toEqual(["new2", "new1", "c5000"]);
    // c4952 and c4951 were the newest page's last two; the first older page starts at c4950.
    expect(ids.slice(50, 54)).toEqual(["c4952", "c4951", "c4950", "c4949"]);
    close();
  });

  test("a deleted chat goes from every page shown, the older ones too", async () => {
    const list = new NewestPages(queryClient, queries.conversationPages("ada"));
    const close = await open(list);
    await list.loadMore();
    roster = roster.filter(
      (each) => each.id !== "c4990" && each.id !== "c4920",
    );
    heardActivity({ channelId: "c4920", deleted: true });
    heardActivity({ channelId: "c4990", deleted: true });
    await settle();
    const ids = list.getSnapshot().items?.map((each) => each.id) ?? [];
    expect(ids).not.toContain("c4920");
    expect(ids).not.toContain("c4990");
    close();
  });

  test("a pull reads it all from the start: the newest page, and the older pages forgotten", async () => {
    const list = new NewestPages(queryClient, queries.conversationPages("ada"));
    const close = await open(list);
    await list.loadMore();
    seen.length = 0;
    await list.refresh();
    expect(asked()).toEqual(["/conversations?limit=50&botId=ada"]);
    expect(list.getSnapshot().items).toHaveLength(50);
    close();
  });

  test("the Chats tab keeps its 100 a page", async () => {
    const list = new NewestPages(queryClient, queries.conversationPages());
    const close = await open(list);
    await list.loadMore();
    expect(asked()).toEqual([
      "/conversations?limit=100",
      "/conversations?limit=100&cursor=100",
    ]);
    close();
  });
});

describe("Reaching you, for a Bot with 5,000 chats", () => {
  test("reads the newest 50 to pick from, not all 5,000; a message in one it has reads nothing, a new chat one page", async () => {
    const list = new NewestPages(
      queryClient,
      queries.reachConversations("ada"),
    );
    const close = await open(list);
    expect(asked()).toEqual(["/conversations?limit=50&botId=ada"]);

    seen.length = 0;
    heardActivity({ channelId: "c4990", lastMessage: "Hello again" });
    await settle();
    expect(asked()).toEqual([]);

    roster = [started("new1", 5_001), ...roster];
    heardActivity({ channelId: "new1" });
    await settle();
    expect(asked()).toEqual(["/conversations?limit=50&botId=ada"]);
    expect(list.getSnapshot().items?.[0]?.id).toBe("new1");
    close();
  });

  test("a connected destination's conversation is read by itself, for its name", async () => {
    const answer = await queryClient.fetchQuery(queries.conversation("c12"));
    expect(answer.conversation.name).toBe("Chat 12");
    expect(asked()).toEqual(["/conversations/c12"]);
  });
});

describe("Memory", () => {
  const memories = () => ({
    queryKey: ["memories"],
    idOf: (each: { id: string }) => each.id,
    readPage: async (page: { limit: number; cursor?: string }) => {
      const answer = await listMemories(ORGANIZATION_ID, ME, page);
      return { items: answer.memories, nextCursor: answer.nextCursor };
    },
  });

  test("a change is written into what is held, not read again; back in view reads only the newest page", async () => {
    const list = new NewestPages(queryClient, memories());
    const close = await open(list);
    await list.loadMore();
    await list.loadMore();
    expect(list.getSnapshot().items).toHaveLength(150);

    seen.length = 0;
    // Switched off, on the third page; another deleted from the first.
    list.patch((items) =>
      items.map((each) =>
        each.id === "m10" ? { ...each, enabled: false } : each,
      ),
    );
    list.patch((items) => items.filter((each) => each.id !== "m140"));
    expect(asked()).toEqual([]);
    const shown = list.getSnapshot().items ?? [];
    expect(shown).toHaveLength(149);
    expect(shown.find((each) => each.id === "m10")?.enabled).toBe(false);

    await list.readNewest();
    expect(asked()).toEqual(["/people/me/memories?limit=50"]);
    // The older pages stay as they were, the change in them too.
    expect(
      list.getSnapshot().items?.find((each) => each.id === "m10")?.enabled,
    ).toBe(false);
    close();
  });
});

describe("Connections: the directory's matches", () => {
  test("a search reads one page of 20, not every page; the next only as asked", async () => {
    const search = directorySearch("git");
    const observer = new InfiniteQueryObserver(
      queryClient,
      pagesOptions(search),
    );
    const stop = observer.subscribe(() => {});
    await until(() => observer.getCurrentResult().data !== undefined);
    expect(asked()).toEqual([
      "/app-directory?source=directory&search=git&limit=20",
    ]);
    await observer.fetchNextPage();
    expect(asked()).toHaveLength(2);
    stop();
  });
});

describe("Teams, found by name", () => {
  for (const knows of [true, false])
    test(`a page at a time, kept to the search ${knows ? "by the server" : "here, on a server from before it"}`, async () => {
      knowsTeamSearch = knows;
      const found = teamsFound(" sales ");
      const observer = new InfiniteQueryObserver(
        queryClient,
        pagesOptions(found),
      );
      const stop = observer.subscribe(() => {});
      await until(() => observer.getCurrentResult().data !== undefined);
      expect(asked()).toEqual(["/teams?limit=50&search=sales"]);
      const names =
        observer
          .getCurrentResult()
          .data?.pages.flatMap((page) => page.items.map((each) => each.name)) ??
        [];
      expect(names.length).toBeGreaterThan(0);
      expect(names.every((name) => name.startsWith("Sales"))).toBe(true);
      stop();
    });
});
