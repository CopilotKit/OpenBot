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
import { SubthreadList } from "@/components/redesign-shell/subthread-list/subthread-list";
import { useBotAttention } from "@/lib/channels/unread";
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
 */
const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
const OPS = "bot_ops";
const SUCCESS = "bot_success";
const SHARED = "office_move";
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
  }),
  row("ops_older", [OPS], 5),
  row("ops_bot_driven", [OPS], 2, { driver: "bot" }),
  row("success_one", [SUCCESS], 4),
];

const bots = [
  { id: OPS, name: "Operations", avatarSeed: "operations" },
  { id: SUCCESS, name: "Success", avatarSeed: "success" },
];
const attention = {
  bots: [attentionOf(OPS, "Operations"), attentionOf(SUCCESS, "Success")],
};

const originalFetch = globalThis.fetch;
let originalOrganization: string | undefined;

function listed(url: URL): Response {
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
          <SubthreadList />
          <BotCounts />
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

const botUnread = (root: HTMLElement, botId: string) =>
  root.querySelector<HTMLElement>(`[data-bot="${botId}"]`)?.dataset.unread;

/** A message said in a conversation, as the server sends it over the socket to this reader. */
function said(
  channelId: string,
  minutes: number,
  by: { botId?: string; personId?: string },
): void {
  const at = ago(minutes);
  const target = conversations.find((one) => one.id === channelId);
  if (target) {
    target.lastMessageAt = at;
    target.lastMessageBotId = by.botId ?? null;
    target.lastMessagePersonId = by.personId ?? null;
  }
  const event: ChannelActivityEvent = {
    channelId,
    organizationId: HERE,
    lastMessage: "A new line.",
    lastMessageAt: at,
    lastMessageAgentId: by.botId ?? null,
    lastMessagePersonId: by.personId ?? null,
    ...(target?.shared ? { shared: true as const } : {}),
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
});
