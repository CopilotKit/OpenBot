import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { SidebarProvider } from "@/components/ui/sidebar";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { browserKeys } from "@/lib/browser/queries";
import { type ChannelSummary, channelKeys } from "@/lib/channels/queries";
import { chiefOfStaffKeys } from "@/lib/chief-of-staff/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { organizationKeys } from "@/lib/organizations/queries";
import { CONVERSATION_VIEW_STORAGE_KEY } from "@/lib/settings/conversation-view";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { tasksListKeys } from "@/lib/tasks-list/queries";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  problem,
} from "./conversations-api";

// Keep the sidebar's live-update socket offline; these tests exercise HTTP pagination.
class OfflineWebSocket extends EventTarget implements WebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  binaryType: BinaryType = "blob";
  bufferedAmount = 0;
  extensions = "";
  protocol = "";
  readyState: WebSocket["readyState"] = 0;
  onclose: WebSocket["onclose"] = null;
  onerror: WebSocket["onerror"] = null;
  onmessage: WebSocket["onmessage"] = null;
  onopen: WebSocket["onopen"] = null;
  readonly url: string;
  constructor(url: string | URL) {
    super();
    this.url = String(url);
  }
  close() {}
  send() {}
}

class ScrollObserver implements IntersectionObserver {
  static active = new Set<ScrollObserver>();
  readonly root;
  readonly rootMargin;
  readonly scrollMargin;
  readonly thresholds = [0];
  private targets = new Set<Element>();
  constructor(
    private callback: IntersectionObserverCallback,
    options: IntersectionObserverInit = {},
  ) {
    this.root = options.root ?? null;
    this.rootMargin = options.rootMargin ?? "0px";
    this.scrollMargin = options.scrollMargin ?? "0px";
    ScrollObserver.active.add(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
    ScrollObserver.active.delete(this);
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
  intersect(isIntersecting = true) {
    this.callback(
      [...this.targets].map((target) => ({
        target,
        isIntersecting,
        intersectionRatio: isIntersecting ? 1 : 0,
        boundingClientRect: target.getBoundingClientRect(),
        intersectionRect: target.getBoundingClientRect(),
        rootBounds: null,
        time: 0,
      })),
      this,
    );
  }
}

let originalFetch: typeof fetch;
let originalWebSocket: typeof WebSocket;
let originalObserver: typeof IntersectionObserver;
let respond: (url: string) => Promise<Response>;
const requests: string[] = [];
/** The signal each request was sent with, by position in `requests`. */
const signals: (AbortSignal | undefined)[] = [];
const clients: QueryClient[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost:3010" });
  originalFetch = globalThis.fetch;
  originalWebSocket = globalThis.WebSocket;
  originalObserver = globalThis.IntersectionObserver;
  globalThis.WebSocket = OfflineWebSocket;
  globalThis.IntersectionObserver = ScrollObserver;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      /*
       * The panel reads the person's tasks too, for a conversation whose Bot handed work to one
       * (`delegatingConversationsQueryOptions`). None here, and not one of the roster's requests.
       */
      if (
        new URL(String(input), "http://localhost:3010").pathname ===
        "/api/v2/organizations/default/tasks"
      )
        return Response.json({ tasks: [], nextCursor: null });
      requests.push(String(input));
      signals.push(init?.signal ?? undefined);
      return respond(String(input));
    },
    { preconnect: originalFetch.preconnect },
  );
});
beforeEach(() => {
  // These rows are found by the Bot's name, which only the Detailed view shows.
  window.localStorage.setItem(CONVERSATION_VIEW_STORAGE_KEY, "detailed");
  requests.length = 0;
  signals.length = 0;
  respond = async () => {
    throw new Error("Unexpected request");
  };
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  expect(ScrollObserver.active.size).toBe(0);
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  globalThis.IntersectionObserver = originalObserver;
  GlobalRegistrator.unregister();
});

function channel(id: string): ChannelSummary {
  return {
    id,
    name: id,
    agentIds: [],
    threadId: id,
    active: true,
    lastMessageAt: null,
    summary: null,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-09-15T00:00:00Z",
    pinned: false,
    lastReadAt: null,
  };
}

function renderSidebar(
  channels: ChannelSummary[] = [channel("Recent conversation")],
  nextCursor: string | null = "older/page",
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  queryClient.setQueryData(userPreferencesQueryOptions("user").queryKey, {
    messageListEmphasis: "thread",
    selfHostBannerDismissed: false,
    dismissedNotices: [],
    narration: null,
    skin: "openbot",
    proactive: "on",
  });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "user",
    email: "user@example.com",
    role: "user",
    onboarding: null,
  });
  queryClient.setQueryData(agentKeys.list(false), []);
  // Read once per page load in the app; the navigation entries depend on the edition.
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  // The sidebar's Bot admin entry reads whether the organization is offered Bot admin, once per page
  // load in the app; answered here (not offered), so only channel requests are counted.
  queryClient.setQueryData(deploymentKeys.botAdmin("default"), false);
  // Which design to draw: the signed-in gate reads it before any page draws (routes/_authed.tsx),
  // so the sidebar's menu finds it answered. Today's design, whose sidebar this is.
  queryClient.setQueryData(deploymentKeys.redesign("default"), false);
  // Read by the sign-in gate before the sidebar is drawn: the one organization, nothing to switch to.
  queryClient.setQueryData(organizationKeys.mine(), {
    organizations: [],
    canCreate: false,
    currentId: "default",
  });
  // The sidebar's attention list polls on its own schedule; this test counts channel requests only.
  queryClient.setQueryDefaults(botLifecycleKeys.attention, {
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
  });
  queryClient.setQueryData(botLifecycleKeys.attention, {
    bots: [],
    lastPingId: null,
  });
  // The Chief of Staff's count in the menu reads the Tasks list; answered here, nothing waiting.
  queryClient.setQueryDefaults(tasksListKeys.list, {
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
  });
  queryClient.setQueryData(tasksListKeys.list, {
    entries: [],
    counts: { needsYou: 0, beingHandled: 0, done: 0, now: 0 },
  });
  // The Chief of Staff's row at the top of Conversations reads who it is; answered here, none yet.
  queryClient.setQueryDefaults(chiefOfStaffKeys.state, {
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
  });
  queryClient.setQueryData(chiefOfStaffKeys.state, {
    chiefOfStaff: null,
    off: null,
  });
  // The Browser button reads whether there is a browser once; answered here so only channel requests are counted.
  queryClient.setQueryData(browserKeys.state, {
    available: false,
    computerId: "",
    open: false,
    tabs: [],
  });
  queryClient.setQueryData(channelKeys.list(), {
    pages: [{ channels, nextCursor }],
    pageParams: [""],
  });
  const routeTree = createRootRoute({
    component: () => (
      <SidebarProvider>
        <AppSidebar />
      </SidebarProvider>
    ),
  });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function activeObserver() {
  const observer = [...ScrollObserver.active][0];
  if (!observer) throw new Error("No active pagination observer");
  return observer;
}

test("message emphasis updates mounted rows from the account preferences cache", async () => {
  const view = renderSidebar();
  const agent = await view.findByText("Recent conversation");
  const row = agent.closest("a");
  if (!row) throw new Error("The conversation's row is not a link");
  const thread = within(row).getByText("New conversation");
  expect(thread.className).toContain("text-sm");
  act(() =>
    clients[0]?.setQueryData(userPreferencesQueryOptions("user").queryKey, {
      messageListEmphasis: "agent",
      selfHostBannerDismissed: false,
      dismissedNotices: [],
      narration: null,
      skin: "openbot",
      proactive: "on",
    }),
  );
  await waitFor(() => expect(agent.className).toContain("text-sm"));
  expect(thread.className).toContain("text-muted-foreground");
});

test("scrolling requests the cursor once, appends older rows, and stops at the final page", async () => {
  const pending = Promise.withResolvers<Response>();
  respond = () => pending.promise;
  const view = renderSidebar();
  expect(await view.findByText("Recent conversation")).toBeTruthy();
  expect(
    view.getByRole("button", { name: "Load older conversations" }),
  ).toBeTruthy();
  await waitFor(() => expect(ScrollObserver.active.size).toBe(1));
  const observer = activeObserver();
  expect(observer.root).toBe(
    view.container.querySelector('[data-sidebar="content"]'),
  );
  act(() => observer.intersect(false));
  expect(requests).toEqual([]);
  act(() => {
    observer.intersect();
    observer.intersect();
  });
  await view.findByRole("button", { name: "Loading older conversations…" });
  expect(requests).toEqual([`${CONVERSATIONS_PATH}?cursor=older%2Fpage`]);
  pending.resolve(
    Response.json(conversationPage([channel("Older conversation")], null)),
  );
  expect(await view.findByText("Older conversation")).toBeTruthy();
  expect(view.getByText("Recent conversation")).toBeTruthy();
  expect(
    view.queryByRole("button", { name: "Load older conversations" }),
  ).toBeNull();
  expect(ScrollObserver.active.size).toBe(0);
});

test("a failed page preserves rows and waits for an explicit retry", async () => {
  respond = async () => problem(503, "Unavailable");
  const view = renderSidebar();
  await view.findByText("Recent conversation");
  await waitFor(() => expect(ScrollObserver.active.size).toBe(1));
  act(() => activeObserver().intersect());
  expect(await view.findByRole("alert")).toHaveProperty(
    "textContent",
    "Couldn't load older conversations.",
  );
  expect(view.getByText("Recent conversation")).toBeTruthy();
  expect(ScrollObserver.active.size).toBe(0);
  expect(requests).toHaveLength(1);
  respond = async () =>
    Response.json(
      conversationPage([channel("Recovered conversation")], "last-page"),
    );
  fireEvent.click(view.getByRole("button", { name: "Try again" }));
  expect(await view.findByText("Recovered conversation")).toBeTruthy();
  expect(requests).toEqual([
    `${CONVERSATIONS_PATH}?cursor=older%2Fpage`,
    `${CONVERSATIONS_PATH}?cursor=older%2Fpage`,
  ]);
  await waitFor(() => expect(ScrollObserver.active.size).toBe(1));
  respond = async () =>
    Response.json(conversationPage([channel("Oldest conversation")], null));
  act(() => activeObserver().intersect());
  expect(await view.findByText("Oldest conversation")).toBeTruthy();
  expect(requests.at(-1)).toBe(`${CONVERSATIONS_PATH}?cursor=last-page`);
});

test("New conversation is a header action, and the panel holds conversations only", async () => {
  const view = renderSidebar();
  const action = await view.findByRole("button", { name: "New conversation" });
  expect(action.getAttribute("href")).toBe("/channel/new");
  // A browser keeps ⌘N for itself, and Shift+N is a capital N: no keys here, ⌘N in OpenBot Desktop.
  expect(action.getAttribute("aria-keyshortcuts")).toBeNull();
  // Artifacts is a section of its own on the strip (app-navigation.test.tsx), not a row in here.
  view.getByRole("searchbox", { name: "Search conversations" });
  const artifacts = view.getAllByRole("link", { name: "Artifacts" });
  expect(artifacts.map((link) => link.getAttribute("data-slot"))).toEqual([
    "strip-item",
  ]);
});

test("pinned conversations sit under Pinned, the rest under Recents", async () => {
  const view = renderSidebar(
    [
      { ...channel("Pinned conversation"), pinned: true },
      channel("Recent conversation"),
    ],
    null,
  );
  await view.findByText("Recent conversation");
  const labels = [
    ...view.container.querySelectorAll('[data-sidebar="group-label"]'),
  ];
  expect(labels.map((label) => label.textContent)).toEqual([
    "Pinned",
    "Recents",
  ]);
  const [pinned, recents] = labels.map((label) => label.parentElement);
  expect(pinned?.textContent).toContain("Pinned conversation");
  expect(pinned?.textContent).not.toContain("Recent conversation");
  expect(recents?.textContent).toContain("Recent conversation");
  expect(recents?.textContent).not.toContain("Pinned conversation");
});

test("with nothing pinned there is no Pinned label, only Recents", async () => {
  const view = renderSidebar([channel("Recent conversation")], null);
  await view.findByText("Recent conversation");
  const labels = [
    ...view.container.querySelectorAll('[data-sidebar="group-label"]'),
  ];
  expect(labels.map((label) => label.textContent)).toEqual(["Recents"]);
});

test("a working conversation says what its Bot is doing where its age goes", async () => {
  const view = renderSidebar(
    [
      { ...channel("Busy conversation"), busy: true },
      {
        ...channel("Waiting conversation"),
        work: [
          {
            kind: "handoff",
            key: "hop",
            botId: "research",
            botName: "Research Bot",
            since: "2026-09-15T00:00:00Z",
          },
        ],
      },
      channel("Idle conversation"),
    ],
    null,
  );
  const status = (name: string) =>
    view.getByText(name).closest("a")?.querySelector('[data-slot="status"]')
      ?.textContent ?? null;
  await view.findByText("Idle conversation");
  expect(status("Busy conversation")).toBe("Working");
  expect(status("Waiting conversation")).toBe("Waiting on Research Bot");
  expect(status("Idle conversation")).toBeNull();
});

function searchUrl(q: string, cursor?: string) {
  const params = new URLSearchParams({ q, limit: "20" });
  if (cursor) params.set("cursor", cursor);
  return `${CONVERSATIONS_PATH}?${params}`;
}

function results(names: string[], nextCursor: string | null = null) {
  return Response.json(conversationPage(names.map(channel), nextCursor));
}

function searchBox(view: ReturnType<typeof renderSidebar>) {
  return view.getByRole("searchbox", { name: "Search conversations" });
}

test("two characters search the whole history on the server and page its results, never the roster", async () => {
  respond = async (url) =>
    url.includes("cursor=")
      ? results(["Older archived match"])
      : results(["Archived conversation"], "search/next");
  const view = renderSidebar();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await view.findByText("Recent conversation");
  await user.type(searchBox(view), "Archived");

  expect(await view.findByText("Archived conversation")).toBeTruthy();
  expect(
    view.getByText("Search conversation names and recent messages"),
  ).toBeTruthy();
  // The roster is not what is on screen, and nothing pages it looking for a match.
  expect(view.queryByText("Recent conversation")).toBeNull();
  expect(
    view.queryByRole("button", { name: "Load older conversations" }),
  ).toBeNull();
  expect(ScrollObserver.active.size).toBe(0);
  // One request for the pause in typing, not one per keystroke.
  expect(requests).toEqual([searchUrl("Archived")]);

  fireEvent.click(view.getByRole("button", { name: "Load more results" }));
  expect(await view.findByText("Older archived match")).toBeTruthy();
  expect(view.getByText("Archived conversation")).toBeTruthy();
  expect(requests).toEqual([
    searchUrl("Archived"),
    searchUrl("Archived", "search/next"),
  ]);
  expect(view.queryByRole("button", { name: "Load more results" })).toBeNull();
  expect(
    requests.some(
      (url) => !new URL(url, "http://openbot.invalid").searchParams.has("q"),
    ),
  ).toBe(false);
  // And nothing at the addresses the list and its search used to have.
  expect(requests.some((url) => url.startsWith("/api/channels"))).toBe(false);
});

test("one character asks for another instead of searching", async () => {
  const view = renderSidebar();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await view.findByText("Recent conversation");
  await user.type(searchBox(view), " A ");

  expect(
    await view.findByText("Type at least 2 characters to search history"),
  ).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(requests).toEqual([]);
  expect(view.queryByText("Searching…")).toBeNull();
  expect(view.queryByText("No conversations match your search")).toBeNull();
});

test("a search on its way says so, and only an answer says nothing matched", async () => {
  const pending = Promise.withResolvers<Response>();
  respond = () => pending.promise;
  const view = renderSidebar();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await view.findByText("Recent conversation");
  await user.type(searchBox(view), "zz");

  expect(await view.findByText("Searching…")).toBeTruthy();
  await waitFor(() => expect(requests).toEqual([searchUrl("zz")]));
  expect(view.getByText("Searching…")).toBeTruthy();
  expect(view.queryByText("No conversations match your search")).toBeNull();

  pending.resolve(results([]));
  expect(
    await view.findByText("No conversations match your search"),
  ).toBeTruthy();
  expect(view.queryByText("Searching…")).toBeNull();
});

test("a failed search says so with Retry, never as no matches", async () => {
  respond = async () => problem(503, "Search is unavailable.");
  const view = renderSidebar();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await view.findByText("Recent conversation");
  await user.type(searchBox(view), "zz");

  expect(await view.findByRole("alert")).toHaveProperty(
    "textContent",
    "Search is unavailable.",
  );
  expect(view.queryByText("No conversations match your search")).toBeNull();

  respond = async () => results(["Recovered match"], "more");
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  expect(await view.findByText("Recovered match")).toBeTruthy();
  expect(requests).toEqual([searchUrl("zz"), searchUrl("zz")]);

  // A later page that fails keeps the results already found.
  respond = async () => problem(503, "Search is unavailable.");
  fireEvent.click(view.getByRole("button", { name: "Load more results" }));
  expect(await view.findByRole("alert")).toHaveProperty(
    "textContent",
    "Couldn't load more results.",
  );
  expect(view.getByText("Recovered match")).toBeTruthy();
  respond = async () => results(["Last match"]);
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  expect(await view.findByText("Last match")).toBeTruthy();
  expect(requests.at(-1)).toBe(searchUrl("zz", "more"));
});

test("a slow answer to an earlier search is abandoned and never replaces the current one", async () => {
  const slow = Promise.withResolvers<Response>();
  respond = async (url) =>
    url === searchUrl("ab") ? slow.promise : results(["Current match"]);
  const view = renderSidebar();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await view.findByText("Recent conversation");
  await user.type(searchBox(view), "ab");
  await waitFor(() => expect(requests).toEqual([searchUrl("ab")]));

  await user.type(searchBox(view), "c");
  expect(await view.findByText("Current match")).toBeTruthy();
  expect(requests).toEqual([searchUrl("ab"), searchUrl("abc")]);
  expect(signals[0]?.aborted).toBe(true);

  slow.resolve(results(["Stale match"]));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(view.queryByText("Stale match")).toBeNull();
  expect(view.getByText("Current match")).toBeTruthy();
});

test("clearing the search puts back the loaded history where it was scrolled, paging as before", async () => {
  respond = async () => results(["Archived conversation"]);
  const view = renderSidebar();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await view.findByText("Recent conversation");
  const root = view.container.querySelector(
    '[data-sidebar="content"]',
  ) as HTMLElement;
  root.scrollTop = 120;

  await user.type(searchBox(view), "Archived");
  expect(await view.findByText("Archived conversation")).toBeTruthy();
  root.scrollTop = 0;

  await user.click(searchBox(view));
  await user.keyboard("{Control>}a{/Control}{Backspace}");
  expect(await view.findByText("Recent conversation")).toBeTruthy();
  expect(view.queryByText("Archived conversation")).toBeNull();
  expect(root.scrollTop).toBe(120);
  expect(
    view.queryByText("Search conversation names and recent messages"),
  ).toBeNull();

  // The roster's own paging is back, from the cursor it had.
  await waitFor(() => expect(ScrollObserver.active.size).toBe(1));
  respond = async () =>
    Response.json(conversationPage([channel("Older conversation")], null));
  act(() => activeObserver().intersect());
  expect(await view.findByText("Older conversation")).toBeTruthy();
  expect(requests).toEqual([
    searchUrl("Archived"),
    `${CONVERSATIONS_PATH}?cursor=older%2Fpage`,
  ]);
});
