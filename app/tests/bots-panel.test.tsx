import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  MutationObserver,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MotionGlobalConfig } from "motion/react";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { resetBotMutationOptions } from "@/lib/bot-lifecycle/mutations";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { deleteChannelMutationOptions } from "@/lib/channels/mutations";
import { type ChannelSummary, channelKeys } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  CONVERSATIONS,
  SectionProvider,
  sectionHasPanel,
  useOpenSection,
} from "@/lib/sections";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  conversationPath,
  noContent,
  ORGANIZATION_PATH,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * The Bots section's panel: every Bot, newest conversation first, all closed and one open at a time,
 * with its latest conversations read from the server by Bot. Pressing a Bot opens or closes it; New
 * conversation under the open Bot starts one with it, and its gear opens its page. Show more reads the
 * next five; the search narrows Bots by name.
 */

class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  close() {}
  send() {}
}

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const clients: QueryClient[] = [];
let served: Record<string, (cursor: string | null) => Response>;
/** Writes the server answers, by method and path; each may change what it lists after. */
let writes: Record<string, () => Response>;
/** What the server lists as the Bots when the app reads them again (listBots). */
let listed: AgentProfile[] | null;
const asked: string[] = [];
/** Every conversation search the panel sent (`q`), and how the server answers one. */
const searches: URLSearchParams[] = [];
let searched: (query: URLSearchParams) => Response;
const BOTS_PATH = `${ORGANIZATION_PATH}/bots`;

beforeAll(() => {
  /*
   * A Bot's conversations grow and shrink as it opens and closes, and the gear fades. This page's
   * stand-in browser never finishes an animation, so a closed Bot's list would stay; here they end at
   * once. The real-browser test (bots-panel-start-conversation.test.tsx) watches them move.
   */
  MotionGlobalConfig.skipAnimations = true;
  GlobalRegistrator.register({ url: "http://localhost/", width: 1280 });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
});
beforeEach(() => {
  window.localStorage.clear();
  asked.length = 0;
  searches.length = 0;
  searched = () => Response.json(conversationPage([]));
  served = {};
  writes = {};
  listed = null;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost/");
      const method = (init?.method ?? "GET").toUpperCase();
      const write = writes[`${method} ${url.pathname}`];
      if (write) return write();
      if (url.pathname === BOTS_PATH && listed)
        return Response.json({ bots: listed, nextCursor: null });
      if (url.pathname === CONVERSATIONS_PATH && url.searchParams.has("q")) {
        searches.push(url.searchParams);
        return searched(url.searchParams);
      }
      if (url.pathname === CONVERSATIONS_PATH) {
        const botId = url.searchParams.get("botId");
        asked.push(botId ?? "(all)");
        const answer = served[botId ?? "(all)"];
        if (answer) return answer(url.searchParams.get("cursor"));
        return Response.json(conversationPage([]));
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  MotionGlobalConfig.skipAnimations = false;
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

const bot = (id: string, name: string, lastConversationAt: string | null) =>
  ({
    id,
    name,
    title: "",
    roleDescription: "",
    avatarSeed: id,
    lastConversationAt,
  }) as unknown as AgentProfile;

function conversation(
  id: string,
  agentIds: string[],
  summary: string,
  lastMessageAt = "2026-11-01T10:00:00.000Z",
): ChannelSummary {
  return {
    id,
    name: "",
    agentIds,
    threadId: id,
    active: true,
    lastMessageAt,
    summary,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-11-01T09:00:00.000Z",
    pinned: false,
    lastReadAt: lastMessageAt,
  } as ChannelSummary;
}

const BOTS = [
  bot("quiet", "Quiet", null),
  bot("finance", "Finance Ops", "2026-11-05T10:00:00.000Z"),
  bot("invoice", "Invoice Review", "2026-11-06T10:00:00.000Z"),
  bot("research", "Research", "2026-11-04T10:00:00.000Z"),
  bot("old", "Old Helper", "2026-10-01T10:00:00.000Z"),
];

function Frame() {
  const { section, show } = useOpenSection();
  return (
    <SidebarShell
      panel={{
        available: sectionHasPanel(section),
        reveal: () => show(CONVERSATIONS),
      }}
    >
      <AppSidebar />
    </SidebarShell>
  );
}

function renderPanel(
  attention: unknown[] = [],
  at = "/bots",
  { conversationSearchWords = false } = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    ...(conversationSearchWords ? { conversationSearchWords } : {}),
  });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "maya",
    name: "Maya Chen",
    email: "maya@example.com",
    role: "user",
    onboarding: null,
  });
  queryClient.setQueryData(userPreferencesQueryOptions("maya").queryKey, {
    messageListEmphasis: "thread",
    selfHostBannerDismissed: true,
    dismissedNotices: [],
    narration: null,
    skin: "openbot",
    proactive: "on",
  });
  queryClient.setQueryData(agentKeys.list(false), BOTS);
  queryClient.setQueryDefaults(botLifecycleKeys.attention, {
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
  });
  queryClient.setQueryData(botLifecycleKeys.attention, {
    bots: attention,
    lastPingId: null,
  });
  queryClient.setQueryData(channelKeys.list(), {
    pages: [{ channels: [], nextCursor: null }],
    pageParams: [""],
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <SectionProvider>
          <Frame />
        </SectionProvider>
      ),
      notFoundComponent: () => null,
    }),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, router, queryClient, user: userEvent.setup({ document }) };
}

/** Each Bot's own link, in the panel's order: not the open Bot's gear. */
const botRows = (view: ReturnType<typeof render>) =>
  [
    ...view.container.querySelectorAll<HTMLElement>(
      "[data-slot=bot-row] button[aria-expanded]",
    ),
  ].map((link) => link.textContent?.trim());

/** A Bot's button by its name (its orb says the name again), and not its gear, "<Bot> settings". */
const botLink = (name: string) => new RegExp(`^${name}(?!.* settings$)`);

/** Press a Bot in the panel, as a person does to open it, or to close it when it is open. */
async function openBot(
  view: ReturnType<typeof render>,
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(await view.findByRole("button", { name: botLink(name) }));
}

test("Bots are listed newest conversation first, and Bots with none last", async () => {
  const { view } = renderPanel();
  await view.findByRole("heading", { level: 2, name: "Bots" });
  expect(botRows(view)).toEqual([
    "Invoice Review",
    "Finance Ops",
    "Research",
    "Old Helper",
    "Quiet",
  ]);
});

test("every Bot starts closed, its caret only a sign; pressing one opens it, its conversations read from the server by Bot", async () => {
  served.invoice = () =>
    Response.json(
      conversationPage([conversation("i1", ["invoice"], "Open Acme invoices")]),
    );
  const { view, user } = renderPanel();
  await view.findByRole("button", { name: botLink("Invoice Review") });
  // Every row has its caret, and a closed Bot's is no button of its own: pressing it presses the Bot.
  const carets = [
    ...view.container.querySelectorAll(
      "[data-slot=bot-row] [data-slot=bot-caret]",
    ),
  ];
  expect(carets).toHaveLength(5);
  expect(
    carets.every(
      (caret) =>
        caret.tagName === "SPAN" &&
        caret.getAttribute("aria-hidden") === "true",
    ),
  ).toBe(true);
  expect(view.queryAllByRole("button", { name: /'s conversations$/ })).toEqual(
    [],
  );
  expect(asked).toEqual([]);

  await openBot(view, user, "Invoice Review");
  expect(await view.findByText("Open Acme invoices")).toBeTruthy();
  expect(asked).toEqual(["invoice"]);
  expect(
    view
      .getByRole("button", { name: botLink("Invoice Review") })
      .getAttribute("aria-expanded"),
  ).toBe("true");
});

test("a Bot's conversations under it are titles and times, without the Bot's orb again", async () => {
  served.invoice = () =>
    Response.json(
      conversationPage([conversation("i1", ["invoice"], "Open Acme invoices")]),
    );
  const { view, user } = renderPanel();
  await openBot(view, user, "Invoice Review");
  const row = (await view.findByText("Open Acme invoices")).closest("a");
  expect(row?.querySelector("[role=img]")).toBeNull();
});

test("a Bot's conversations under it are named by slot, for whatever reads the panel", async () => {
  served.invoice = () =>
    Response.json(
      conversationPage([
        conversation("i1", ["invoice"], "Open Acme invoices"),
        conversation("i2", ["invoice"], "Vendor follow-up"),
      ]),
    );
  const { view, user } = renderPanel();
  await openBot(view, user, "Invoice Review");
  await view.findByText("Vendor follow-up");
  const invoice = view
    .getByRole("button", { name: botLink("Invoice Review") })
    .closest("li");
  const rows = [
    ...(invoice?.querySelectorAll<HTMLElement>(
      "[data-slot=bot-conversation-row]",
    ) ?? []),
  ];
  expect(rows.map((row) => row.getAttribute("href"))).toEqual([
    "/channel/i1",
    "/channel/i2",
  ]);
});

/** What the server answers a reset with: the counts it deleted. */
const RESET = {
  validateOnly: false,
  deleted: {
    conversations: 1,
    sharedConversationsKept: 0,
    memorySources: 0,
    memories: 0,
    routines: 0,
    responsibilities: 0,
    followUps: 0,
    formedMemories: 0,
    backgroundResearch: 0,
    standingApprovals: 0,
  },
};

/** The Bots as the server lists them once Invoice Review has no conversations left. */
const withoutInvoiceConversations = () =>
  BOTS.map((each) =>
    each.id === "invoice" ? { ...each, lastConversationAt: null } : each,
  );

test("a Bot that is reset leaves the top of the panel, and its conversations go from under it", async () => {
  let reset = false;
  served.invoice = () =>
    Response.json(
      conversationPage(
        reset ? [] : [conversation("i1", ["invoice"], "Open Acme invoices")],
      ),
    );
  writes[`POST ${BOTS_PATH}/invoice/reset`] = () => {
    reset = true;
    listed = withoutInvoiceConversations();
    return Response.json(RESET);
  };
  const { view, queryClient, user } = renderPanel();
  await openBot(view, user, "Invoice Review");
  await view.findByText("Open Acme invoices");
  expect(botRows(view)[0]).toBe("Invoice Review");

  await new MutationObserver(
    queryClient,
    resetBotMutationOptions(queryClient),
  ).mutate("invoice");

  await waitFor(() =>
    expect(botRows(view)).toEqual([
      "Finance Ops",
      "Research",
      "Old Helper",
      "Invoice Review",
      "Quiet",
    ]),
  );
  const invoice = view
    .getByRole("button", { name: botLink("Invoice Review") })
    .closest("li");
  await waitFor(() =>
    expect(invoice?.textContent).toContain(
      "No conversations with this Bot yet.",
    ),
  );
  expect(view.queryByText("Open Acme invoices")).toBeNull();
});

test("deleting a Bot's last conversation moves the Bot down the panel", async () => {
  let deleted = false;
  served.invoice = () =>
    Response.json(
      conversationPage(
        deleted ? [] : [conversation("i1", ["invoice"], "Open Acme invoices")],
      ),
    );
  writes[`DELETE ${conversationPath("i1")}`] = () => {
    deleted = true;
    listed = withoutInvoiceConversations();
    return noContent();
  };
  const { view, queryClient, user } = renderPanel();
  await openBot(view, user, "Invoice Review");
  await view.findByText("Open Acme invoices");
  expect(botRows(view)[0]).toBe("Invoice Review");

  await new MutationObserver(
    queryClient,
    deleteChannelMutationOptions(queryClient),
  ).mutate("i1");

  await waitFor(() => expect(botRows(view)[0]).toBe("Finance Ops"));
  expect(botRows(view)).toContain("Invoice Review");
  expect(botRows(view).indexOf("Invoice Review")).toBe(3);
});

/*
 * The template library is the Bots page's Templates tab, and the panel is not that page: pressing
 * Bots opens the panel. Without a way in from the panel, the library was New Bot and then Browse
 * templates. From the sidebar it is two presses: Bots, then Browse templates.
 */
test("from the sidebar, Bots and then Browse templates reach the Templates tab", async () => {
  const { view, user, router } = renderPanel([], "/");
  await user.click(await view.findByRole("link", { name: "Bots" }));
  await view.findByRole("heading", { level: 2, name: "Bots" });
  const browse = view.getByRole("link", { name: "Browse templates" });
  expect(browse.getAttribute("href")).toBe("/bots/templates");
  // Above the Bots, so a long list never pushes it out of sight.
  const firstBot = view.container.querySelector("[data-slot=bot-row]");
  expect(
    firstBot &&
      browse.compareDocumentPosition(firstBot) &
        Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  await user.click(browse);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/bots/templates"),
  );
  // Selected while the library is the page.
  expect(
    view
      .getByRole("link", { name: "Browse templates" })
      .getAttribute("data-status"),
  ).toBe("active");
});

test("pressing a Bot opens it and leaves the page where it is, closing the Bot that was open", async () => {
  served.old = () =>
    Response.json(conversationPage([conversation("o1", ["old"], "Last year")]));
  served.invoice = () =>
    Response.json(
      conversationPage([conversation("i1", ["invoice"], "Open Acme invoices")]),
    );
  const { view, user, router } = renderPanel();

  await openBot(view, user, "Old Helper");
  expect(await view.findByText("Last year")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/bots");

  await openBot(view, user, "Invoice Review");
  expect(await view.findByText("Open Acme invoices")).toBeTruthy();
  await waitFor(() => expect(view.queryByText("Last year")).toBeNull());
  expect(router.state.location.pathname).toBe("/bots");
  expect(
    view
      .getAllByRole("button", { name: /^(Old Helper|Invoice Review)/ })
      .map((each) => each.getAttribute("aria-expanded")),
  ).toEqual(["true", "false"]);
  // No button of its own beside the Bot: its caret is only a sign.
  expect(view.queryAllByRole("button", { name: /'s conversations$/ })).toEqual(
    [],
  );
  await openBot(view, user, "Invoice Review");
  await waitFor(() =>
    expect(view.queryByText("Open Acme invoices")).toBeNull(),
  );
});

test("Show more reads the next five under the Bot, and goes when there are no more", async () => {
  const first = Array.from({ length: 5 }, (_, index) =>
    conversation(`f${index}`, ["invoice"], `First ${index}`),
  );
  served.invoice = (cursor) =>
    Response.json(
      cursor === "next"
        ? conversationPage([conversation("f5", ["invoice"], "Sixth one")])
        : conversationPage(first, "next"),
    );
  const { view, user } = renderPanel();
  await openBot(view, user, "Invoice Review");
  await view.findByText("First 4");
  await user.click(view.getByRole("button", { name: "Show more" }));
  expect(await view.findByText("Sixth one")).toBeTruthy();
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Show more" })).toBeNull(),
  );
});

test("a Bot's conversations that fail to load say so, with Retry, never as none", async () => {
  let fail = true;
  served.invoice = () =>
    fail
      ? Response.json(
          { title: "Down", status: 500, detail: "Down" },
          { status: 500 },
        )
      : Response.json(
          conversationPage([conversation("i1", ["invoice"], "Back again")]),
        );
  const { view, user } = renderPanel();
  await openBot(view, user, "Invoice Review");
  const retry = await view.findByRole("button", { name: "Retry" });
  const invoice = view
    .getByRole("button", { name: botLink("Invoice Review") })
    .closest("li");
  expect(invoice?.contains(retry)).toBe(true);
  expect(invoice?.textContent).not.toContain(
    "No conversations with this Bot yet.",
  );
  fail = false;
  await user.click(retry);
  expect(await view.findByText("Back again")).toBeTruthy();
});

test("the search narrows Bots by name, and says when none match", async () => {
  const { view, user } = renderPanel();
  const search = await view.findByRole("searchbox", { name: "Search Bots" });
  await user.type(search, "fin");
  await waitFor(() => expect(botRows(view)).toEqual(["Finance Ops"]));
  await user.type(search, "zzz");
  expect(await view.findByText(/No Bots match/)).toBeTruthy();
  // Bots alone where the server doesn't offer more: no conversation is searched or listed.
  expect(search.getAttribute("placeholder")).toBe("Search Bots…");
  expect(view.queryByRole("heading", { name: "Conversations" })).toBeNull();
  expect(searches).toEqual([]);
});

/*
 * THE BOTS SEARCH FINDS CONVERSATIONS TOO (Atai, in dogfooding): where the server offers it, under
 * the Bots that match, a Conversations group lists the conversations found by their own words, each
 * naming its Bot and opening the conversation.
 */
const QUOTE =
  "Northwind is cheapest on paper, but once freight is added the Acme invoice for the Q3 refresh comes in lower overall.";

function foundConversation(
  id: string,
  agentIds: string[],
  summary: string,
): ChannelSummary {
  return {
    ...conversation(id, agentIds, summary),
    opening: "Compare the supplier quotes",
    lastMessage: QUOTE,
  };
}

test("the search lists the conversations that match under the Bots, naming their Bot, and opens one", async () => {
  searched = (query) =>
    Response.json(
      conversationPage(
        query.get("q") === "invoice"
          ? [
              foundConversation("f1", ["finance"], "Hardware budget"),
              foundConversation("g1", ["finance", "research"], "Vendor list"),
            ]
          : [],
        query.get("q") === "invoice" && !query.get("cursor") ? "page/2" : null,
      ),
    );
  const { view, router, user } = renderPanel([], "/bots", {
    conversationSearchWords: true,
  });
  const search = await view.findByRole("searchbox", { name: "Search Bots" });
  expect(search.getAttribute("placeholder")).toBe(
    "Search Bots and conversations…",
  );
  await user.type(search, "invoice");

  // The Bot that matches first, then the conversations under their own heading.
  await waitFor(() => expect(botRows(view)).toEqual(["Invoice Review"]));
  const heading = await view.findByRole("heading", { name: "Conversations" });
  const one = await view.findByRole("link", { name: /Hardware budget/ });
  expect(one.textContent).toContain("Finance Ops · ");
  expect(one.textContent).toContain("Acme invoice");
  expect(one.getAttribute("href")).toBe("/channel/f1");
  const group = view.getByRole("link", { name: /Vendor list/ });
  expect(group.textContent).toContain("Finance Ops, Research · ");
  expect(group.getAttribute("href")).toBe("/group/g1");
  const invoiceBot = view.getByRole("button", {
    name: botLink("Invoice Review"),
  });
  expect(
    invoiceBot.compareDocumentPosition(heading) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // By the conversations' own words: a Bot's name never brings its conversations along.
  expect(searches.at(-1)?.get("match")).toBe("words");

  // The next page when asked, in the panel's Show more.
  searched = () =>
    Response.json(
      conversationPage([foundConversation("f2", ["finance"], "Freight costs")]),
    );
  await user.click(
    view.getByRole("button", { name: "Show more conversations that match" }),
  );
  expect(await view.findByRole("link", { name: /Freight costs/ })).toBeTruthy();
  expect(searches.at(-1)?.get("cursor")).toBe("page/2");

  await user.click(one);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/f1"),
  );
});

test("a search no Bot matches still lists the conversations that do, and says once when neither does", async () => {
  searched = (query) =>
    Response.json(
      conversationPage(
        query.get("q") === "acme"
          ? [foundConversation("f1", ["finance"], "Hardware budget")]
          : [],
      ),
    );
  const { view, user } = renderPanel([], "/bots", {
    conversationSearchWords: true,
  });
  const search = await view.findByRole("searchbox", { name: "Search Bots" });
  await user.type(search, "acme");
  expect(
    await view.findByRole("link", { name: /Hardware budget/ }),
  ).toBeTruthy();
  expect(botRows(view)).toEqual([]);
  expect(view.queryByText(/No Bots match/)).toBeNull();

  await user.clear(search);
  await user.type(search, "zzzz");
  expect(
    await view.findByText("No Bots or conversations match “zzzz”."),
  ).toBeTruthy();
  expect(view.queryByText(/No Bots match/)).toBeNull();
  expect(view.queryByRole("heading", { name: "Conversations" })).toBeNull();
});

test("a conversation search that failed says so with Retry, never as no conversations", async () => {
  let fail = true;
  searched = () =>
    fail
      ? Response.json({ error: "down" }, { status: 503 })
      : Response.json(
          conversationPage([
            foundConversation("f1", ["finance"], "Hardware budget"),
          ]),
        );
  const { view, user } = renderPanel([], "/bots", {
    conversationSearchWords: true,
  });
  const search = await view.findByRole("searchbox", { name: "Search Bots" });
  await user.type(search, "acme");
  const group = (
    await view.findByRole("heading", { name: "Conversations" })
  ).closest("section");
  await waitFor(() =>
    expect(group?.querySelector("[role=alert]")).toBeTruthy(),
  );
  expect(view.getByText(/No Bots match/)).toBeTruthy();
  expect(view.queryByText(/No Bots or conversations match/)).toBeNull();
  fail = false;
  await user.click(view.getByRole("button", { name: "Retry" }));
  expect(
    await view.findByRole("link", { name: /Hardware budget/ }),
  ).toBeTruthy();
});

/*
 * Bold means unread, on a Bot's row as on a conversation's. What waits on the person from a Bot is
 * not unread, and opening a conversation does not answer it: it is the Bots page's count, at the
 * row's end. Sam's Chief of Staff row was bold for what waited on him and never cleared.
 */
test("a Bot with something waiting on you shows how many at its row's end, is not bold, and says what to a screen reader", async () => {
  const { view } = renderPanel([
    {
      botId: "research",
      name: "Research",
      questions: 1,
      approvals: 0,
      handoffs: 0,
      unread: 0,
      paused: false,
      notify: "all",
      items: 2,
      tasks: { needsInput: 0, ready: 1, failed: 0 },
    },
  ]);
  const said = await view.findByText(
    "1 question, 2 things need you, 1 task to review",
  );
  expect(said.className).toContain("sr-only");
  const row = said.closest("[data-slot=bot-row]") as HTMLElement;
  expect(row.textContent).toContain("Research");
  const orb = row.querySelector(".bot-orb") as HTMLElement;
  expect(orb.getAttribute("aria-label")).toBe("Research");
  expect(orb.dataset.state).toBe("idle");
  expect(row.hasAttribute("data-unread")).toBe(false);
  // The Bots page's count: what it is stopped on, not what its check-ins found.
  const count = row.querySelector("[data-slot=bot-needs-you]") as HTMLElement;
  expect(count.textContent).toBe("2");
  expect(count.getAttribute("aria-hidden")).toBe("true");
});

test("a Bot with an unread conversation is bold, orb and name, with no count", async () => {
  const { view } = renderPanel([
    {
      botId: "research",
      name: "Research",
      questions: 0,
      approvals: 0,
      handoffs: 0,
      unread: 1,
      paused: false,
      notify: "all",
      items: 0,
      tasks: { needsInput: 0, ready: 0, failed: 0 },
    },
  ]);
  const said = await view.findByText("1 unread");
  const row = said.closest("[data-slot=bot-row]") as HTMLElement;
  expect(row.hasAttribute("data-unread")).toBe(true);
  expect((row.querySelector(".bot-orb") as HTMLElement).dataset.state).toBe(
    "waiting",
  );
  expect(row.querySelector("[data-slot=bot-needs-you]")).toBeNull();
});

test("New Bot is in the panel's header", async () => {
  const { view } = renderPanel();
  // A link drawn as the header's icon button.
  const add = await view.findByRole("button", { name: "New Bot" });
  expect(add.getAttribute("href")).toBe("/bots?new=true");
});

test("opening a conversation from under its Bot keeps the Bots panel there", async () => {
  served.invoice = () =>
    Response.json(
      conversationPage([conversation("i1", ["invoice"], "Open Acme invoices")]),
    );
  const { view, user, router } = renderPanel();
  await openBot(view, user, "Invoice Review");
  await user.click(await view.findByText("Open Acme invoices"));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/i1"),
  );
  expect(view.getByRole("heading", { level: 2, name: "Bots" })).toBeTruthy();
});

test("a Bot's pinned conversations stay first under it, whatever moved since", async () => {
  // As a live message leaves the cache: a newer unpinned one ahead of the pinned one.
  served.invoice = () =>
    Response.json(
      conversationPage([
        conversation(
          "new",
          ["invoice"],
          "Just now",
          "2026-11-09T10:00:00.000Z",
        ),
        {
          ...conversation("pin", ["invoice"], "Pinned one"),
          pinned: true,
        },
      ]),
    );
  const { view, user } = renderPanel();
  await openBot(view, user, "Invoice Review");
  await view.findByText("Just now");
  // The Bots panel's own rows: the Conversations panel stays mounted beside it, out of sight.
  const panel = view
    .getByRole("heading", { level: 2, name: "Bots" })
    .closest("[data-slot=section-panel]");
  const titles = [
    ...(panel?.querySelectorAll<HTMLElement>(
      "[data-slot=bot-conversation-row]",
    ) ?? []),
  ].map((link) => link.textContent);
  expect(titles[0]).toContain("Pinned one");
  expect(titles[1]).toContain("Just now");
});

test("after switching to Conversations, a conversation opened there keeps Conversations", async () => {
  served.invoice = () =>
    Response.json(
      conversationPage([conversation("i1", ["invoice"], "Open Acme invoices")]),
    );
  served["(all)"] = () =>
    Response.json(
      conversationPage([conversation("c9", ["finance"], "From the list")]),
    );
  const { view, user, router } = renderPanel();
  await openBot(view, user, "Invoice Review");
  await user.click(await view.findByText("Open Acme invoices"));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/i1"),
  );
  await user.click(view.getByRole("button", { name: "Chats" }));
  await view.findByRole("heading", { level: 2, name: "Conversations" });
  await router.navigate({
    to: "/channel/$channelId",
    params: { channelId: "c9" },
  });
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/c9"),
  );
  expect(
    view.getByRole("heading", { level: 2, name: "Conversations" }),
  ).toBeTruthy();
});

test("an open Bot has New conversation first, which starts one with it and is selected while it is the page", async () => {
  served.invoice = () =>
    Response.json(
      conversationPage([conversation("i1", ["invoice"], "Open Acme invoices")]),
    );
  const { view, user, router } = renderPanel();
  await openBot(view, user, "Invoice Review");
  await view.findByText("Open Acme invoices");
  const invoice = view
    .getByRole("button", { name: botLink("Invoice Review") })
    .closest("li") as HTMLElement;
  const under = [...invoice.querySelectorAll("[data-slot=bot-row] ~ div a")];
  expect(under.map((link) => link.textContent)).toEqual([
    "New conversation",
    expect.stringContaining("Open Acme invoices"),
  ]);
  const fresh = view.getByRole("link", {
    name: "New conversation with Invoice Review",
  });
  expect(fresh.getAttribute("href")).toBe("/?bot=invoice");
  // Opening the Bot went nowhere: its new conversation is a press of its own.
  expect(fresh.getAttribute("data-status")).not.toBe("active");
  await user.click(fresh);
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(router.state.location.search).toEqual({ bot: "invoice" });
  // The compose mark first, then the words.
  expect(fresh.firstElementChild?.tagName.toLowerCase()).toBe("svg");
  expect(fresh.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  await waitFor(() => expect(fresh.getAttribute("data-status")).toBe("active"));
});

/*
 * Atai's #2845 opened the Bot's page when the open Bot was pressed again. Pressing a Bot now only
 * opens and closes it, anywhere on its row but the gear, and leaves the page where it is.
 */
test("pressing the open Bot closes it, and the page stays where it is", async () => {
  served.invoice = () =>
    Response.json(
      conversationPage([conversation("i1", ["invoice"], "Open Acme invoices")]),
    );
  const { view, user, router } = renderPanel();
  await openBot(view, user, "Invoice Review");
  await user.click(await view.findByText("Open Acme invoices"));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/i1"),
  );

  await openBot(view, user, "Invoice Review");
  await waitFor(() =>
    expect(view.queryByText("Open Acme invoices")).toBeNull(),
  );
  expect(
    view
      .getByRole("button", { name: botLink("Invoice Review") })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  expect(router.state.location.pathname).toBe("/channel/i1");
  expect(view.queryAllByRole("link", { name: / settings$/ })).toEqual([]);

  // Pressed again, closed: it opens, and the page still stays.
  await openBot(view, user, "Invoice Review");
  expect(await view.findByText("Open Acme invoices")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/channel/i1");
});

test("only the open Bot has a gear, on its row before its caret, and the gear opens the Bot's page", async () => {
  const { view, user, router } = renderPanel();
  await view.findByRole("button", { name: botLink("Invoice Review") });
  expect(view.queryAllByRole("link", { name: / settings$/ })).toEqual([]);

  await openBot(view, user, "Invoice Review");
  const gear = await view.findByRole("link", {
    name: "Invoice Review settings",
  });
  expect(view.getAllByRole("link", { name: / settings$/ })).toEqual([gear]);
  expect(gear.getAttribute("href")).toBe("/bots/invoice");
  const row = gear.closest("[data-slot=bot-row]") as HTMLElement;
  expect(
    [...row.querySelectorAll("a, button")].map(
      (each) => each.getAttribute("aria-label") ?? each.textContent?.trim(),
    ),
  ).toEqual(["Invoice Review", "Invoice Review settings"]);
  // Before the caret, which is only a sign.
  expect(
    gear.closest("span")?.nextElementSibling?.getAttribute("data-slot"),
  ).toBe("bot-caret");

  // Opening another Bot moves the gear to it.
  await openBot(view, user, "Old Helper");
  await view.findByRole("link", { name: "Old Helper settings" });
  expect(
    view.getAllByRole("link", { name: / settings$/ }).map((each) => {
      return each.getAttribute("aria-label");
    }),
  ).toEqual(["Old Helper settings"]);

  await user.click(view.getByRole("link", { name: "Old Helper settings" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/bots/old"));
});

/* #2936's + on every Bot's row did what pressing the Bot does now. */
test("no Bot's row has a + any more: a new conversation is the row under the open Bot", async () => {
  const { view, user } = renderPanel();
  await openBot(view, user, "Invoice Review");
  await view.findByRole("link", { name: "Invoice Review settings" });
  expect(
    view.container.querySelectorAll(
      '[data-slot=bot-row] a[href^="/channel/new"]',
    ),
  ).toHaveLength(0);
  // The only New conversation is the row under the open Bot.
  expect(
    view
      .getAllByRole("link", { name: /^New conversation with / })
      .map((each) => each.getAttribute("aria-label")),
  ).toEqual(["New conversation with Invoice Review"]);
});

/*
 * A Bot's row counts what waits on the person from it, and says what in words, last, where the dot
 * that said it was. Opening the Bot answers nothing, so both stay while it is open. No row has a
 * dot any more, so each ends in its caret.
 */
test("what waits on you stays through opening and closing the Bot; every row ends in its caret", async () => {
  const { view, user } = renderPanel([
    {
      botId: "invoice",
      name: "Invoice Review",
      questions: 1,
      approvals: 0,
      handoffs: 0,
      unread: 0,
      paused: false,
      notify: "all",
      items: 0,
      tasks: { needsInput: 0, ready: 0, failed: 0 },
    },
  ]);
  const row = (await view.findByText("1 question")).closest(
    "[data-slot=bot-row]",
  ) as HTMLElement;
  const count = () =>
    row.querySelector("[data-slot=bot-needs-you]")?.textContent;
  // Last in the row, after the caret, and outside the Bot's button.
  expect(row.lastElementChild?.textContent).toBe("1 question");
  expect(row.querySelector("button [data-slot=bot-waiting]")).toBeNull();
  expect(count()).toBe("1");
  // A Bot with nothing waiting: no count, nothing said.
  const other = (
    await view.findByRole("button", { name: botLink("Finance Ops") })
  ).closest("[data-slot=bot-row]") as HTMLElement;
  expect((other.querySelector(".bot-orb") as HTMLElement).dataset.state).toBe(
    "idle",
  );
  expect(other.querySelector("[data-slot=bot-waiting]")).toBeNull();
  expect(other.querySelector("[data-slot=bot-needs-you]")).toBeNull();

  await openBot(view, user, "Invoice Review");
  await view.findByRole("link", { name: "Invoice Review settings" });
  expect(count()).toBe("1");
  expect(row.lastElementChild?.textContent).toBe("1 question");

  await openBot(view, user, "Invoice Review");
  await waitFor(() =>
    expect(
      view.queryByRole("link", { name: "Invoice Review settings" }),
    ).toBeNull(),
  );
  expect(count()).toBe("1");
  expect(view.getByText("1 question")).toBeTruthy();

  // No dot, and no place kept for one: every row but the waiting Bot's ends in its caret.
  expect(row.querySelector(".bg-warning")).toBeNull();
  for (const each of view.container.querySelectorAll("[data-slot=bot-row]"))
    if (each !== row)
      expect(each.lastElementChild?.getAttribute("data-slot")).toBe(
        "bot-caret",
      );
});

test("an open Bot with no conversations says so, and offers nothing more in the sentence: New conversation is above it", async () => {
  const { view, user } = renderPanel();
  await openBot(view, user, "Finance Ops");
  const none = await view.findByText("No conversations with this Bot yet.");
  expect(none.querySelector("a")).toBeNull();
});

test("a Bot's row is filled only on hover, not for being where the page is", async () => {
  const { view, router } = renderPanel();
  await view.findByRole("heading", { level: 2, name: "Bots" });
  await router.navigate({ to: "/", search: { bot: "invoice" } });
  const bot = await view.findByRole("button", {
    name: botLink("Invoice Review"),
  });
  const row = bot.closest("[data-slot=bot-row]") as HTMLElement;
  expect(bot.className.split(/\s+/)).not.toContain("bg-sidebar-accent");
  expect(row.className.split(/\s+/)).not.toContain("bg-sidebar-accent");
  expect(row.className.split(/\s+/)).toContain("hover:bg-sidebar-accent");
});

test("right-clicking a Bot offers its page, Manage", async () => {
  const { view, user, router } = renderPanel();
  const old = await view.findByRole("button", { name: botLink("Old Helper") });
  fireEvent.contextMenu(old);
  await user.click(
    await view.findByRole("menuitem", { name: "Manage Old Helper" }),
  );
  await waitFor(() => expect(router.state.location.pathname).toBe("/bots/old"));
});
