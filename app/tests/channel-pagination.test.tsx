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
import { CommandMenu } from "@/components/navigation/command-menu";
import { SidebarProvider } from "@/components/ui/sidebar";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { browserKeys } from "@/lib/browser/queries";
import { type ChannelSummary, channelKeys } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { organizationKeys } from "@/lib/organizations/queries";
import { CONVERSATION_VIEW_STORAGE_KEY } from "@/lib/settings/conversation-view";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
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
  readyState = 0;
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
  readonly thresholds = [0];
  private targets = new Set<Element>();
  constructor(
    private callback: IntersectionObserverCallback,
    options: IntersectionObserverInit = {},
  ) {
    this.root = options.root ?? null;
    this.rootMargin = options.rootMargin ?? "0px";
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
        {/* What the panel's Search row opens. */}
        <CommandMenu />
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
  // The row's title, not the New conversation row at the top of the panel.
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

/*
 * The top of the panel says what its rows do, as Claude's sidebar does: New conversation and
 * Search are rows with words and their shortcuts, not an unlabeled icon and a box.
 */
test("New conversation is a row with its name and its shortcut", async () => {
  const view = renderSidebar([channel("Recent conversation")], null);
  const row = await view.findByRole("link", { name: "New conversation" });
  expect(row.getAttribute("href")).toBe("/channel/new");
  expect(row.getAttribute("aria-keyshortcuts")).toBe("Shift+N");
  expect(row.textContent).toContain("N");
});

test("Search opens the command palette, and the panel has no search box of its own", async () => {
  const view = renderSidebar([channel("Recent conversation")], null);
  const search = await view.findByRole("button", { name: /^Search/ });
  expect(search.getAttribute("aria-keyshortcuts")).toBe("Meta+K Control+K");
  expect(view.queryByRole("textbox")).toBeNull();
  await userEvent.setup({ document }).click(search);
  expect(
    await view.findByRole("dialog", { name: "Command palette" }),
  ).toBeTruthy();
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

test("a working conversation says what its Bot is doing on a line under its title", async () => {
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
