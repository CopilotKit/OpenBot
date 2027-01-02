import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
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
import { markChannelReadMutationOptions } from "@/lib/channels/mutations";
import { cachedRow, useBotAttention } from "@/lib/channels/unread";
import {
  applyToLists,
  type ChannelActivityEvent,
} from "@/lib/channels/use-channel-events";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerBotAttention, answerBotsList, attentionOf } from "./bots-api";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Shared conversations in the new design's subthread list, through the list's own components on a
 * stand-in server that answers listConversations as the spec says: with botId alone, every
 * conversation the Bot takes part in, a shared one marked `shared`; with archived or driver (the
 * ranked subthread list), the Bot's subthreads only, shared ones left out. A shared conversation
 * shows under each of its Bots, newest first among the subthreads, and opens on the group screen. A
 * colleague's message makes it unread without adding to the Bot's count; the reader's own doesn't.
 * Only a mention draws a count on the row, and reading the conversation clears it in the list held.
 */
const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
const OPS = "bot_ops";
const SUCCESS = "bot_success";
const SHARED = "office_move";
const ASSISTANT = "bot_assistant";
const THEIR_BOT = "bot_theirs";
const UNNAMED = "just_shared";
const now = Date.parse("2026-12-30T12:00:00Z");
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
  lastReadAt: string | null;
  canRename: boolean;
  task: boolean;
  work: never[];
  shared?: true;
  others?: { names: string[]; more: number };
  unreadMentions?: number;
};

function row(
  id: string,
  botIds: string[],
  minutes: number,
  extra: Partial<Wire> = {},
): Wire {
  return {
    id,
    name: botIds.join(", "),
    botIds,
    threadId: `${id}_t`,
    active: true,
    lastMessageAt: ago(minutes),
    summary: id,
    opening: null,
    lastMessage: "Done.",
    lastMessageBotId: botIds[0] ?? null,
    lastMessagePersonId: null,
    createdAt: ago(minutes),
    pinned: false,
    pinRank: null,
    archivedAt: null,
    driver: "person",
    lastReadAt: ago(minutes),
    canRename: true,
    task: false,
    work: [],
    ...extra,
  };
}

const conversations: Wire[] = [
  row("ops_newest", [OPS], 1),
  row(SHARED, [OPS, SUCCESS], 3, {
    shared: true,
    lastMessageBotId: null,
    lastMessage: "I've booked the movers.",
    unreadMentions: 0,
  }),
  row("ops_older", [OPS], 5),
  row("ops_bot_driven", [OPS], 2, { driver: "bot" }),
  row("success_one", [SUCCESS], 4),
  // Started by a colleague with their own private Bot first and the reader's General Assistant
  // second, and the reader in it: nobody has written in it yet, so it has no name and no first words.
  // The server names who else is in it, as the reader may see them (`others`).
  row(UNNAMED, [THEIR_BOT, ASSISTANT], 6, {
    shared: true,
    summary: null,
    opening: null,
    lastMessage: null,
    lastMessageBotId: null,
    lastMessageAt: null,
    others: { names: ["Jordan Rivera", "General Assistant"], more: 0 },
  }),
  row("assistant_own", [ASSISTANT], 7, { summary: null, opening: null }),
];

const bots = [
  { id: OPS, name: "Operations", avatarSeed: "operations" },
  { id: SUCCESS, name: "Success", avatarSeed: "success" },
  { id: ASSISTANT, name: "General Assistant", avatarSeed: "assistant" },
];
const attention = {
  bots: [
    attentionOf(OPS, "Operations"),
    attentionOf(SUCCESS, "Success"),
    attentionOf(ASSISTANT, "General Assistant"),
  ],
};

const originalFetch = globalThis.fetch;
let originalOrganization: string | undefined;

/** How many times a list of conversations was read. */
let listReads = 0;

function listed(url: URL): Response {
  listReads += 1;
  const query = url.searchParams;
  let rows = conversations;
  const botId = query.get("botId");
  if (botId) rows = rows.filter((one) => one.botIds.includes(botId));
  const ranked = query.has("archived") || query.has("driver");
  // The ranked subthread list leaves shared conversations out.
  if (ranked) rows = rows.filter((one) => one.shared !== true);
  if (query.get("archived") === "false")
    rows = rows.filter((one) => !one.archivedAt);
  const driver = query.get("driver");
  if (driver) rows = rows.filter((one) => one.driver === driver);
  rows = [...rows].sort((one, other) =>
    (other.lastMessageAt ?? "").localeCompare(one.lastMessageAt ?? ""),
  );
  return Response.json({ conversations: rows, nextCursor: null });
}

/**
 * happy-dom lays nothing out, so every box is 0 by 0 and the list's virtual rows draw none. The
 * list's scroller gets the size a desktop window gives it (the design's 310px column, 900px high);
 * every other box keeps happy-dom's own.
 */
function sizeTheList(): () => void {
  const proto = HTMLElement.prototype;
  const saved = {
    offsetHeight: Object.getOwnPropertyDescriptor(proto, "offsetHeight"),
    offsetWidth: Object.getOwnPropertyDescriptor(proto, "offsetWidth"),
  };
  const sized = (name: "offsetHeight" | "offsetWidth", size: number) => {
    const own = saved[name];
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement) {
        if (this.id === "topicList") return size;
        return own?.get?.call(this) ?? 0;
      },
    });
  };
  sized("offsetHeight", 900);
  sized("offsetWidth", 310);
  return () => {
    for (const [name, own] of Object.entries(saved))
      if (own) Object.defineProperty(proto, name, own);
      else Reflect.deleteProperty(proto, name);
  };
}
let unsize = () => {};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:53113/" });
  unsize = sizeTheList();
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(HERE);
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1:53113");
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.pathname.endsWith("/deployment"))
        return Response.json({
          edition: "team",
          generativeUi: true,
          selfHostBanner: false,
          localEvaluation: false,
          sharedConversations: true,
          redesign: true,
          personalOrder: true,
        });
      if (url.pathname === ME_PATH)
        return meResponse({
          user: { id: "dana", role: "user", email: "dana@example.test" },
        });
      const botList = answerBotsList(input, init, { visible: bots });
      if (botList) return botList;
      const counts = answerBotAttention(input, init, attention);
      if (counts) return counts;
      if (url.pathname === `${ORGANIZATION_PATH}/tasks`)
        return Response.json({ tasks: [], nextCursor: null });
      if (
        method === "GET" &&
        url.pathname === `${ORGANIZATION_PATH}/conversations`
      )
        return listed(url);
      const one = conversations.find(
        (each) =>
          url.pathname === `${ORGANIZATION_PATH}/conversations/${each.id}`,
      );
      if (one && method === "GET")
        return Response.json({ conversation: { ...one, members: [] } });
      // markConversationRead: the server stamps the read and clears the person's mentions.
      const read = conversations.find(
        (each) =>
          url.pathname ===
          `${ORGANIZATION_PATH}/conversations/${each.id}/mark-read`,
      );
      if (read && method === "POST") {
        read.lastReadAt = read.lastMessageAt;
        if (read.unreadMentions !== undefined) read.unreadMentions = 0;
        return new Response(null, { status: 204 });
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

/** Each Bot's unread as the app draws it: what every Bot count and the rail read. */
function BotCounts() {
  const counts = useBotAttention();
  return (
    <ul aria-label="Bot counts">
      {(counts ?? []).map((bot) => (
        <li data-bot={bot.botId} data-unread={bot.unread} key={bot.botId} />
      ))}
    </ul>
  );
}

/** The list and the Bots' counts, on a router made once the page exists, at `path`. */
function view(path: string) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: createRootRoute({
      component: () => (
        <ShellProvider>
          <SidePanelProvider>
            <SubthreadList />
            <BotCounts />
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
  return { container, router };
}

/** The rows of the Subthreads section, top to bottom, by the conversation each opens. */
const subthreadIds = (root: HTMLElement) =>
  Array.from(
    root.querySelectorAll<HTMLElement>(
      '[data-group="rest"] button[data-topic]',
    ),
  ).map((button) => button.dataset.ref);

const sharedButton = (root: HTMLElement) =>
  root.querySelector<HTMLButtonElement>(
    `button[data-topic][data-ref="${SHARED}"]`,
  );

/** The count drawn on the shared row, if any. */
const mentionBadge = (root: HTMLElement) =>
  sharedButton(root)?.querySelector<HTMLElement>(".mention-count") ?? null;

const botUnread = (root: HTMLElement, botId: string) =>
  root.querySelector<HTMLElement>(`[data-bot="${botId}"]`)?.dataset.unread;

/** A message said in a conversation, as the server sends it over the socket to this reader. */
function said(
  channelId: string,
  minutes: number,
  by: { botId?: string; personId?: string; mentionsReader?: boolean },
): void {
  const at = ago(minutes);
  const target = conversations.find((one) => one.id === channelId);
  if (target) {
    target.lastMessageAt = at;
    target.lastMessageBotId = by.botId ?? null;
    target.lastMessagePersonId = by.personId ?? null;
    if (by.mentionsReader)
      target.unreadMentions = (target.unreadMentions ?? 0) + 1;
  }
  // The frame carries the count only to the person a message mentions.
  const event: ChannelActivityEvent = {
    channelId,
    organizationId: HERE,
    lastMessage: "A new line.",
    lastMessageAt: at,
    lastMessageAgentId: by.botId ?? null,
    lastMessagePersonId: by.personId ?? null,
    ...(target?.shared ? { shared: true as const } : {}),
    ...(by.mentionsReader && target
      ? { unreadMentions: target.unreadMentions }
      : {}),
  };
  act(() => applyToLists(queryClient, event));
}

test("a shared conversation shows under each of its Bots, newest first, and opens on the group screen", async () => {
  const { container, router } = view(`/bot?agent=${OPS}`);
  await waitFor(
    () =>
      expect(subthreadIds(container)).toEqual([
        "ops_newest",
        SHARED,
        "ops_older",
      ]),
    { timeout: 3000 },
  );

  await act(() =>
    router.navigate({ to: "/bot", search: { agent: SUCCESS } } as never),
  );
  await waitFor(
    () => expect(subthreadIds(container)).toEqual([SHARED, "success_one"]),
    { timeout: 3000 },
  );

  act(() => sharedButton(container)?.click());
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(`/group/${SHARED}`),
  );
  cleanup();
});

test("a shared conversation nobody has written in is listed under Subthreads by who else is in it, never as a new subthread of the reader's own", async () => {
  // FOUND IN REAL USE: it read "New subthread", like the reader's own empty one beside it.
  const { container } = view(`/bot?agent=${ASSISTANT}`);
  await waitFor(
    () => expect(subthreadIds(container)).toEqual([UNNAMED, "assistant_own"]),
    { timeout: 3000 },
  );
  const titleOf = (id: string) =>
    container
      .querySelector(`[data-group="rest"] button[data-topic][data-ref="${id}"]`)
      ?.querySelector(".topic-title")?.textContent;
  expect(titleOf(UNNAMED)).toBe("Jordan Rivera, General Assistant, and you");
  // The reader's own subthread with nothing in it keeps the neutral default.
  expect(titleOf("assistant_own")).toBe("New subthread");
  cleanup();
});

test("a colleague's newer message makes the shared row unread without adding to its Bots' counts, and the reader's own doesn't", async () => {
  const { container } = view(`/bot?agent=${OPS}`);
  await waitFor(() => expect(sharedButton(container)).toBeTruthy(), {
    timeout: 3000,
  });
  await waitFor(() => expect(botUnread(container, OPS)).toBe("0"));
  expect(sharedButton(container)?.classList.contains("is-unread")).toBe(false);

  // A colleague writes in the shared conversation: bold, and no Bot's count moves.
  said(SHARED, 0.5, { personId: "maya" });
  await waitFor(() =>
    expect(sharedButton(container)?.classList.contains("is-unread")).toBe(true),
  );
  expect(botUnread(container, OPS)).toBe("0");
  expect(botUnread(container, SUCCESS)).toBe("0");
  // A message that names nobody draws no count.
  expect(mentionBadge(container)).toBeNull();

  // The reader answers from another device: theirs names nobody, so it reads as read.
  said(SHARED, 0.25, {});
  await waitFor(() =>
    expect(sharedButton(container)?.classList.contains("is-unread")).toBe(
      false,
    ),
  );
  expect(botUnread(container, OPS)).toBe("0");

  // The same count does move for a Bot's answer in one of its own subthreads.
  said("ops_older", 0.1, { botId: OPS });
  await waitFor(() => expect(botUnread(container, OPS)).toBe("1"));
  cleanup();
});

test("a mention draws a count on the shared row, and reading it clears the count in the list held, with no read of the list", async () => {
  const { container } = view(`/bot?agent=${OPS}`);
  await waitFor(() => expect(sharedButton(container)).toBeTruthy(), {
    timeout: 3000,
  });

  await waitFor(() => expect(botUnread(container, OPS)).toBeDefined());
  const opsCount = botUnread(container, OPS);
  expect(mentionBadge(container)).toBeNull();

  // A colleague @mentions the reader: the frame carries the count, the row is bold with a 1.
  said(SHARED, 0.05, { personId: "maya", mentionsReader: true });
  await waitFor(() =>
    expect(mentionBadge(container)?.dataset.mentions).toBe("1"),
  );
  expect(sharedButton(container)?.classList.contains("is-unread")).toBe(true);
  // Still no Bot's count moves: a mention is the person's, not a Bot's.
  expect(botUnread(container, OPS)).toBe(opsCount);

  // A plain message after it keeps the count the reader hasn't read yet.
  said(SHARED, 0.04, { personId: "theo" });
  expect(mentionBadge(container)?.dataset.mentions).toBe("1");

  // Opening it marks it read: the count goes from the list held at once, without reading it again.
  const reads = listReads;
  await act(async () => {
    await queryClient
      .getMutationCache()
      .build(queryClient, markChannelReadMutationOptions(queryClient))
      .execute(SHARED);
  });
  await waitFor(() => expect(mentionBadge(container)).toBeNull());
  expect(sharedButton(container)?.classList.contains("is-unread")).toBe(false);
  expect(listReads).toBe(reads);

  // A later plain message makes it bold again, and brings no old count back. Stamped a minute after
  // the read, which the app stamped with its own clock.
  const readAt = Date.parse(
    conversations.find((one) => one.id === SHARED)?.lastReadAt ?? "",
  );
  const marked = cachedRow(queryClient, SHARED)?.lastReadAt ?? "";
  const after = (Math.max(readAt, Date.parse(marked)) - now) / -60_000 - 1;
  said(SHARED, after, { personId: "maya" });
  await waitFor(() =>
    expect(sharedButton(container)?.classList.contains("is-unread")).toBe(true),
  );
  expect(mentionBadge(container)).toBeNull();
});
