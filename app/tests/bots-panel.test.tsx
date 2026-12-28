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
import { EXPANDED_BOTS_STORAGE_KEY } from "@/lib/bots/panel";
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

/** Each Bot's name, in the panel's order. */
const botRows = (view: ReturnType<typeof render>) =>
  [
    ...view.container.querySelectorAll<HTMLElement>(
      "[data-slot=bot-row] [data-slot=bot-name]",
    ),
  ].map((name) => name.textContent?.trim());

/** A Bot's caret, the button that opens and closes its conversations (Guido's #2936). */
const caretOf = (name: string) =>
  new RegExp(`^(Show|Hide) ${name}'s conversations$`);

/** A Bot's own link, to its page: its name (its orb says the name again). */
const botLink = (name: string) => new RegExp(`^${name}`);

/** Press a Bot's caret, as a person does to open it, or to close it when it is open. */
async function openBot(
  view: ReturnType<typeof render>,
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(await view.findByRole("button", { name: caretOf(name) }));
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

test("every Bot starts closed; its caret opens it, its conversations read from the server by Bot", async () => {
  served.invoice = () =>
    Response.json(
      conversationPage([conversation("i1", ["invoice"], "Open Acme invoices")]),
    );
  const { view, user } = renderPanel();
  await view.findByRole("button", { name: caretOf("Invoice Review") });
  // Every Bot has its caret, a button of its own, and every one starts closed.
  const carets = view.getAllByRole("button", { name: /'s conversations$/ });
  expect(carets).toHaveLength(5);
  expect(carets.map((caret) => caret.getAttribute("aria-expanded"))).toEqual([
    "false",
    "false",
    "false",
    "false",
    "false",
  ]);
  expect(asked).toEqual([]);

  await openBot(view, user, "Invoice Review");
  expect(await view.findByText("Open Acme invoices")).toBeTruthy();
  expect(asked).toEqual(["invoice"]);
  expect(
    view
      .getByRole("button", { name: caretOf("Invoice Review") })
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
    .getByRole("button", { name: caretOf("Invoice Review") })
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
    .getByRole("button", { name: caretOf("Invoice Review") })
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

/*
 * Several Bots open at once, and this browser remembers which (Guido's #2936): the panel comes back
 * as the person left it.
 */
test("several Bots stay open at once, the page stays where it is, and this browser remembers which", async () => {
  served.old = () =>
    Response.json(conversationPage([conversation("o1", ["old"], "Last year")]));
  served.invoice = () =>
    Response.json(
      conversationPage([conversation("i1", ["invoice"], "Open Acme invoices")]),
    );
  const { view, user, router } = renderPanel();

  await openBot(view, user, "Old Helper");
  expect(await view.findByText("Last year")).toBeTruthy();
  await openBot(view, user, "Invoice Review");
  expect(await view.findByText("Open Acme invoices")).toBeTruthy();
  // Opening one leaves the other open, and the page where it was.
  expect(view.getByText("Last year")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/bots");
  expect(
    JSON.parse(window.localStorage.getItem(EXPANDED_BOTS_STORAGE_KEY) ?? "{}"),
  ).toEqual({ old: true, invoice: true });

  // Closed with its caret: it stays closed, in this browser too.
  await openBot(view, user, "Invoice Review");
  await waitFor(() =>
    expect(view.queryByText("Open Acme invoices")).toBeNull(),
  );
  expect(
    JSON.parse(window.localStorage.getItem(EXPANDED_BOTS_STORAGE_KEY) ?? "{}"),
  ).toEqual({ old: true, invoice: false });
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
    .getByRole("button", { name: caretOf("Invoice Review") })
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
    name: caretOf("Invoice Review"),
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

test("a + on every Bot's row, open or closed, starts a conversation with it", async () => {
  const { view, user, router } = renderPanel();
  await view.findByRole("button", { name: caretOf("Invoice Review") });
  // On every Bot, between its name and its caret.
  expect(
    view
      .getAllByRole("link", { name: /^New conversation with / })
      .map((each) => each.getAttribute("aria-label")),
  ).toEqual([
    "New conversation with Invoice Review",
    "New conversation with Finance Ops",
    "New conversation with Research",
    "New conversation with Old Helper",
    "New conversation with Quiet",
  ]);
  const fresh = view.getByRole("link", {
    name: "New conversation with Invoice Review",
  });
  const row = fresh.closest("[data-slot=bot-row]") as HTMLElement;
  expect(
    [...row.children].map(
      (each) =>
        each.getAttribute("aria-label") ??
        each.querySelector("[data-slot=bot-name]")?.textContent,
    ),
  ).toEqual([
    "Invoice Review",
    "New conversation with Invoice Review",
    "Show Invoice Review's conversations",
  ]);
  expect(fresh.getAttribute("href")).toBe("/?bot=invoice");
  // Nothing under an open Bot starts one: the + above it does.
  await openBot(view, user, "Invoice Review");
  expect(
    view.getAllByRole("link", { name: "New conversation with Invoice Review" }),
  ).toHaveLength(1);
  await user.click(fresh);
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(router.state.location.search).toEqual({ bot: "invoice" });
});

test("the caret closes an open Bot, and the page stays where it is", async () => {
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
      .getByRole("button", { name: caretOf("Invoice Review") })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  expect(router.state.location.pathname).toBe("/channel/i1");
});

test("a Bot's name opens its page, and no row has a gear", async () => {
  const { view, user, router } = renderPanel();
  await view.findByRole("button", { name: caretOf("Old Helper") });
  await openBot(view, user, "Old Helper");
  expect(view.queryAllByRole("link", { name: / settings$/ })).toEqual([]);
  const old = view.getByRole("link", { name: botLink("Old Helper") });
  expect(old.getAttribute("href")).toBe("/bots/old");
  await user.click(old);
  await waitFor(() => expect(router.state.location.pathname).toBe("/bots/old"));
});

/*
 * A Bot's row counts what waits on the person from it, inside its name's link, and says what in
 * words to a screen reader. Opening the Bot answers nothing, so both stay while it is open. Every
 * row ends in its caret.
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
  expect(count()).toBe("1");
  expect(row.querySelector("a [data-slot=bot-waiting]")?.textContent).toBe(
    "1 question",
  );
  // A Bot with nothing waiting: no count, nothing said.
  const other = (
    await view.findByRole("link", { name: botLink("Finance Ops") })
  ).closest("[data-slot=bot-row]") as HTMLElement;
  expect((other.querySelector(".bot-orb") as HTMLElement).dataset.state).toBe(
    "idle",
  );
  expect(other.querySelector("[data-slot=bot-waiting]")).toBeNull();
  expect(other.querySelector("[data-slot=bot-needs-you]")).toBeNull();

  await openBot(view, user, "Invoice Review");
  expect(count()).toBe("1");
  await openBot(view, user, "Invoice Review");
  expect(count()).toBe("1");
  expect(view.getByText("1 question")).toBeTruthy();

  for (const each of view.container.querySelectorAll("[data-slot=bot-row]"))
    expect(each.lastElementChild?.getAttribute("data-slot")).toBe("bot-caret");
});

test("an open Bot with no conversations says so, and Start one opens home's box with that Bot, as the + does", async () => {
  const { view, user, router } = renderPanel();
  await openBot(view, user, "Finance Ops");
  const start = await view.findByRole("link", {
    name: "Start one with Finance Ops",
  });
  expect(start.closest("p")?.textContent).toBe(
    "No conversations with this Bot yet. Start one.",
  );
  await user.click(start);
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(router.state.location.search).toEqual({ bot: "finance" });
});

test("a Bot's row is filled only on hover, not for being where the page is", async () => {
  const { view, router } = renderPanel();
  await view.findByRole("heading", { level: 2, name: "Bots" });
  await router.navigate({ to: "/", search: { bot: "invoice" } });
  const bot = await view.findByRole("link", {
    name: botLink("Invoice Review"),
  });
  const row = bot.closest("[data-slot=bot-row]") as HTMLElement;
  expect(bot.className).not.toMatch(/(?:^|\s)bg-/);
  expect(row.className).not.toMatch(/(?:^|\s)bg-/);
  expect(bot.classList.contains("hover:bg-foreground/5")).toBe(true);
});
test("right-clicking a Bot offers a new conversation with it, and its page, Manage", async () => {
  const { view, user, router } = renderPanel();
  const old = await view.findByRole("link", { name: botLink("Old Helper") });
  fireEvent.contextMenu(old);
  expect(
    await view.findByRole("menuitem", {
      name: "New conversation with Old Helper",
    }),
  ).toBeTruthy();
  await user.click(
    await view.findByRole("menuitem", { name: "Manage Old Helper" }),
  );
  await waitFor(() => expect(router.state.location.pathname).toBe("/bots/old"));
});
