import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type InfiniteData,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import { SidePanelProvider } from "@/components/redesign-shell/side-panel/side-panel";
import { SubthreadList } from "@/components/redesign-shell/subthread-list/subthread-list";
import {
  type AttentionBody,
  botAttentionQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import {
  type ChannelPage,
  channelKeys,
  channelListQueryOptions,
  subthreadListInfiniteQueryOptions,
} from "@/lib/channels/queries";
import {
  applyToLists,
  parseChannelSocketMessage,
} from "@/lib/channels/use-channel-events";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerBotAttention, answerBotsList, attentionOf } from "./bots-api";
import {
  CONVERSATIONS_PATH,
  ORGANIZATION_PATH,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A CONVERSATION ARCHIVED, BROUGHT BACK, DELETED OR MOVED TO ANOTHER BOT IN ONE TAB LEAVES OR
 * JOINS EVERY LIST THE PERSON'S OTHER TAB HOLDS. This test's page is the second tab: its list of subthreads, drawn by the
 * list's own components, and its roster, in one query cache. The first tab's writes reach it only as
 * the server tells every one of the person's tabs, on the conversation-events socket, in the frames
 * the server sends (parsed as the socket's handler parses them), on a stand-in server that answers
 * listConversations and getConversation as the spec says.
 *
 * FOUND ON STAGING (build 344, two tabs of one person): a new subthread reached the other tab in
 * about a second and a rename at once, but an archived subthread never left the other tab's list.
 * The server's word of an archive is the person's own `pinned` frame, the pin as it stands; the
 * handler patched the pin, saw nothing change, and left every list as it was.
 */
const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
const OPS = "bot_ops";
const now = Date.parse("2027-01-01T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

type Wire = {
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
  lastMessagePersonId: string | null;
  createdAt: string;
  pinned: boolean;
  pinRank: string | null;
  archivedAt: string | null;
  driver: "person" | "bot";
  originConversationId: string | null;
  lastReadAt: string | null;
  canRename: boolean;
  task: boolean;
  work: never[];
  main?: boolean;
};

function row(id: string, minutes: number, extra: Partial<Wire> = {}): Wire {
  return {
    id,
    name: "Operations",
    botIds: [OPS],
    threadId: `${id}_t`,
    active: true,
    lastMessageAt: ago(minutes),
    summary: id,
    opening: null,
    lastMessage: "Done.",
    lastMessageBotId: OPS,
    lastMessagePersonId: null,
    createdAt: ago(minutes),
    pinned: false,
    pinRank: null,
    archivedAt: null,
    driver: "person",
    originConversationId: "ops_main",
    lastReadAt: ago(minutes),
    canRename: true,
    task: false,
    work: [],
    ...extra,
  };
}

/** What the server holds for the person: their main chat, a plain conversation, three subthreads. */
const held: Wire[] = [
  row("ops_main", 60, { main: true, originConversationId: null }),
  row("conv_plain", 40, { originConversationId: null }),
  row("sub_a", 1),
  row("sub_b", 2),
  row("sub_c", 3),
];
const one = (id: string) => held.find((each) => each.id === id) as Wire;
const isSubthread = (each: Wire) => each.originConversationId !== null;

const SUCCESS = "bot_success";
const bots = [
  { id: OPS, name: "Operations", avatarSeed: "operations" },
  { id: SUCCESS, name: "Success", avatarSeed: "success" },
];

/**
 * A Bot's unread count as the server keeps it: its conversations with a Bot's message after the
 * person last read them, none archived.
 */
const unreadHeld = (botId: string) =>
  held.filter(
    (each) =>
      each.botIds.includes(botId) &&
      each.archivedAt === null &&
      each.lastMessageBotId !== null &&
      (each.lastReadAt ?? "") < (each.lastMessageAt ?? ""),
  ).length;

/** Reads of a list wait on this: a slow server, so what shows before a read lands can be seen. */
let listsHeld: Promise<void> = Promise.resolve();
const originalFetch = globalThis.fetch;
let originalOrganization: string | undefined;

/**
 * listConversations as the server answers it: with `subthreads`, the person's subthreads, none
 * archived with `archived=false`; without, the conversation list, archived ones too (the roster).
 */
function listed(url: URL): Response {
  const query = url.searchParams;
  let rows = held.filter((each) =>
    query.get("subthreads") === "true"
      ? isSubthread(each) && each.main !== true
      : !isSubthread(each),
  );
  if (query.get("archived") === "false")
    rows = rows.filter((each) => each.archivedAt === null);
  const botId = query.get("botId");
  if (botId) rows = rows.filter((each) => each.botIds.includes(botId));
  rows = rows.toSorted((a, b) =>
    (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? ""),
  );
  return Response.json({
    conversations: rows,
    nextCursor: null,
    ...(query.get("subthreads") === "true"
      ? {
          driverCounts: {
            person: rows.filter((each) => each.driver === "person").length,
            bot: rows.filter((each) => each.driver === "bot").length,
            all: rows.length,
          },
        }
      : {}),
  });
}

function sizeTheList(): () => void {
  const proto = HTMLElement.prototype;
  const saved = Object.getOwnPropertyDescriptor(proto, "offsetHeight");
  Object.defineProperty(proto, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.id === "topicList") return 900;
      return saved?.get?.call(this) ?? 0;
    },
  });
  return () => {
    if (saved) Object.defineProperty(proto, "offsetHeight", saved);
    else Reflect.deleteProperty(proto, "offsetHeight");
  };
}
let unsize = () => {};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:53117/" });
  unsize = sizeTheList();
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(HERE);
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1:53117");
      const path = decodeURIComponent(url.pathname);
      const method = (init?.method ?? "GET").toUpperCase();
      if (path.endsWith("/deployment"))
        return Response.json({
          edition: "team",
          generativeUi: true,
          selfHostBanner: false,
          localEvaluation: false,
          redesign: true,
          personalOrder: true,
          mainConversations: true,
          subthreadList: true,
        });
      if (path === ME_PATH)
        return meResponse({
          user: { id: "dana", role: "user", email: "dana@example.test" },
        });
      const botList = answerBotsList(input, init, { visible: bots });
      if (botList) return botList;
      const counts = answerBotAttention(input, init, {
        bots: [
          attentionOf(OPS, "Operations", { unread: unreadHeld(OPS) }),
          attentionOf(SUCCESS, "Success", { unread: unreadHeld(SUCCESS) }),
        ],
      });
      if (counts) return counts;
      if (path === `${ORGANIZATION_PATH}/tasks`)
        return Response.json({ tasks: [], nextCursor: null });
      if (method === "GET" && path === CONVERSATIONS_PATH) {
        await listsHeld;
        return listed(url);
      }
      if (method === "GET" && path.startsWith(`${CONVERSATIONS_PATH}/`)) {
        const found = held.find(
          (each) => path === `${CONVERSATIONS_PATH}/${each.id}`,
        );
        if (found) return Response.json({ conversation: found });
      }
      return problem(404, "Not served here.", "NOT_FOUND");
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterAll(async () => {
  cleanup();
  queryClient.clear();
  await settleReactWork();
  globalThis.fetch = originalFetch;
  setCurrentOrganization(originalOrganization);
  unsize();
  await GlobalRegistrator.unregister();
});

/** The second tab: Home's list of subthreads (or a Bot's, at `/bot?agent=`), and the roster. */
async function secondTab(at = "/") {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [at] }),
    routeTree: createRootRoute({
      component: () => (
        <ShellProvider>
          <SidePanelProvider>
            <SubthreadList />
          </SidePanelProvider>
        </ShellProvider>
      ),
    }),
  });
  const { container } = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await queryClient.fetchInfiniteQuery(channelListQueryOptions());
  await waitFor(() => expect(shown(container)).toContain("sub_a"), {
    timeout: 4000,
  });
  return container;
}

/** The rows the list draws, by the conversation each opens. */
const shown = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>("button[data-topic]")).map(
    (button) => button.dataset.ref,
  );

/** A conversation's row in the roster this tab holds. */
const onRoster = (id: string) =>
  queryClient
    .getQueryData<InfiniteData<ChannelPage>>(channelKeys.list())
    ?.pages.flatMap((page) => page.channels)
    .find((each) => each.id === id);

/**
 * The frame the server sends the person's own tabs for an archive, a bring-back or a pin
 * (`announceToOwnTabs`): the pin as it stands, and nothing else of what changed.
 */
function ownArrangement(id: string) {
  return JSON.stringify({
    channelId: id,
    organizationId: HERE,
    memberIds: ["dana"],
    lastMessage: null,
    lastMessageAt: null,
    lastMessageAgentId: null,
    pinned: one(id).pinned,
  });
}

/** What the socket's handler does with a frame: parsed, then laid on every list. */
function heard(frame: string) {
  const activity = parseChannelSocketMessage(frame, HERE);
  if (!activity || "resync" in activity) throw new Error("not activity");
  act(() => applyToLists(queryClient, activity));
}

/** Every test starts from nothing archived, every conversation Operations', on a page of its own. */
async function fresh(run: () => Promise<void>) {
  for (const each of held) {
    each.archivedAt = null;
    each.botIds = [OPS];
    each.name = "Operations";
    each.lastReadAt = each.lastMessageAt;
  }
  try {
    await run();
  } finally {
    cleanup();
    queryClient.clear();
    await settleReactWork();
  }
}

test("a subthread archived in another tab leaves this tab's list, and a conversation archived there reads as archived on this tab's roster", () =>
  fresh(async () => {
    const root = await secondTab();
    expect(shown(root)).toEqual(["sub_a", "sub_b", "sub_c"]);

    // The first tab archives sub_a, then conv_plain: the server tells the person's tabs.
    one("sub_a").archivedAt = ago(0);
    heard(ownArrangement("sub_a"));
    one("conv_plain").archivedAt = ago(0);
    heard(ownArrangement("conv_plain"));

    await waitFor(() => expect(shown(root)).toEqual(["sub_b", "sub_c"]), {
      timeout: 3000,
    });
    // The roster keeps archived ones, as a reload gives them, marked as the server marks them.
    await waitFor(() =>
      expect(Boolean(onRoster("conv_plain")?.archivedAt)).toBe(true),
    );
  }));

test("a subthread brought back in another tab returns to this tab's list", () =>
  fresh(async () => {
    const root = await secondTab();
    // Archived in the first tab while this one was open.
    one("sub_b").archivedAt = ago(0);
    heard(ownArrangement("sub_b"));
    await waitFor(() => expect(shown(root)).toEqual(["sub_a", "sub_c"]), {
      timeout: 3000,
    });

    // Undo, or Unarchive, in the first tab.
    one("sub_b").archivedAt = null;
    heard(ownArrangement("sub_b"));
    await waitFor(
      () => expect(shown(root)).toEqual(["sub_a", "sub_b", "sub_c"]),
      { timeout: 3000 },
    );

    // Brought back in a list read again while it was archived, which no longer holds it.
    one("sub_b").archivedAt = ago(0);
    heard(ownArrangement("sub_b"));
    await waitFor(() => expect(shown(root)).toEqual(["sub_a", "sub_c"]), {
      timeout: 3000,
    });
    await act(() =>
      queryClient.refetchQueries({ queryKey: channelKeys.subthreadLists() }),
    );
    one("sub_b").archivedAt = null;
    heard(ownArrangement("sub_b"));
    await waitFor(
      () => expect(shown(root)).toEqual(["sub_a", "sub_b", "sub_c"]),
      { timeout: 3000 },
    );
  }));

test("a subthread deleted in another tab leaves this tab's list at once, not a read later", () =>
  fresh(async () => {
    const root = await secondTab();
    expect(shown(root)).toContain("sub_c");

    // Deleted in the first tab: gone on the server, and every member told. The server is slow to
    // answer a read of a list, so the row must go on the event's word alone.
    const deleted = one("sub_c");
    held.splice(held.indexOf(deleted), 1);
    let answer = () => {};
    listsHeld = new Promise((release) => {
      answer = release;
    });
    try {
      heard(
        JSON.stringify({
          channelId: "sub_c",
          organizationId: HERE,
          memberIds: ["dana"],
          lastMessage: null,
          lastMessageAt: null,
          lastMessageAgentId: null,
          deleted: true,
        }),
      );
      await waitFor(() => expect(shown(root)).toEqual(["sub_a", "sub_b"]), {
        timeout: 1500,
      });
    } finally {
      answer();
      listsHeld = Promise.resolve();
      held.push(deleted);
    }
  }));

/*
 * FOUND ON STAGING (1.5): a conversation moved to another Bot in one tab stayed under the Bot it left
 * in the other tab until a reload. The server now tells every member's tabs of a move with the same
 * frame as an archive, their own pin as it stands.
 */
test("a conversation moved to another Bot in another tab leaves the old Bot's list here, joins the new Bot's, and reads as the new Bot's on the roster", () =>
  fresh(async () => {
    const root = await secondTab(`/bot?agent=${OPS}`);
    expect(shown(root)).toEqual(["sub_a", "sub_b", "sub_c"]);
    // The new Bot's list, read earlier in this tab and held in the cache, not on screen.
    const successList = subthreadListInfiniteQueryOptions(SUCCESS, undefined);
    await queryClient.fetchInfiniteQuery(successList);
    expect(listedIn(SUCCESS)).toEqual([]);

    // The first tab carries sub_a and conv_plain on with Success: the server tells the tabs.
    for (const id of ["sub_a", "conv_plain"]) {
      one(id).botIds = [SUCCESS];
      one(id).name = "Success";
      heard(ownArrangement(id));
    }

    await waitFor(() => expect(shown(root)).toEqual(["sub_b", "sub_c"]), {
      timeout: 3000,
    });
    await waitFor(() =>
      expect(onRoster("conv_plain")?.agentIds).toEqual([SUCCESS]),
    );
    // The new Bot's list, drawn next, holds it: read again, not the stale answer from before.
    await act(() => queryClient.fetchInfiniteQuery(successList));
    expect(listedIn(SUCCESS)).toEqual(["sub_a"]);
  }));

/*
 * A Bot's unread count is the server's (each Bot's conversations with a Bot's message unread, archived
 * ones left out). In another tab it moves with the conversation: moved to another Bot, the count
 * leaves the Bot it left and joins the new one; archived, it leaves its Bot's count.
 */
test("an unread conversation moved to another Bot in another tab moves its unread between the two Bots' counts here", () =>
  fresh(async () => {
    one("conv_plain").lastReadAt = ago(60);
    const root = await secondTab(`/bot?agent=${OPS}`);
    const stop = countsOnScreen();
    try {
      await waitFor(() =>
        expect([unreadOf(OPS), unreadOf(SUCCESS)]).toEqual([1, 0]),
      );
      expect(shown(root)).toContain("sub_a");

      one("conv_plain").botIds = [SUCCESS];
      one("conv_plain").name = "Success";
      heard(ownArrangement("conv_plain"));

      await waitFor(
        () => expect([unreadOf(OPS), unreadOf(SUCCESS)]).toEqual([0, 1]),
        { timeout: 3000 },
      );
    } finally {
      stop();
    }
  }));

test("an unread subthread archived in another tab leaves its Bot's unread count here", () =>
  fresh(async () => {
    one("sub_b").lastReadAt = ago(60);
    const root = await secondTab();
    const stop = countsOnScreen();
    try {
      await waitFor(() => expect(unreadOf(OPS)).toBe(1));
      // The count is read once here; from now on only the event may move it.
      let reads = 0;
      const unwatch = queryClient.getQueryCache().subscribe((event) => {
        if (
          event.type === "updated" &&
          event.action.type === "fetch" &&
          event.query.queryKey[1] === attentionKey[1]
        )
          reads += 1;
      });
      try {
        one("sub_b").archivedAt = ago(0);
        heard(ownArrangement("sub_b"));
        await waitFor(() => expect(shown(root)).toEqual(["sub_a", "sub_c"]), {
          timeout: 3000,
        });
        await waitFor(() => expect(unreadOf(OPS)).toBe(0), { timeout: 3000 });
        expect(reads).toBe(0);
      } finally {
        unwatch();
      }
    } finally {
      stop();
    }
  }));

const attentionKey = botAttentionQueryOptions().queryKey;

/** A Bot's unread count as this tab holds it, from the server's answer and what moved it since. */
const unreadOf = (botId: string) =>
  queryClient
    .getQueryData<AttentionBody>(attentionKey)
    ?.bots.find((bot) => bot.botId === botId)?.unread;

/** The Bots' counts drawn, as the Bots panel draws them: the query watched, so it is on screen. */
function countsOnScreen(): () => void {
  const watching = new QueryObserver(queryClient, botAttentionQueryOptions());
  return watching.subscribe(() => {});
}

/** The ids a Bot's list of subthreads in this tab's cache holds. */
const listedIn = (botId: string) =>
  (
    queryClient.getQueryData<InfiniteData<ChannelPage>>(
      channelKeys.subthreadList(botId, null),
    )?.pages ?? []
  ).flatMap((page) => page.channels.map((each) => each.id));
