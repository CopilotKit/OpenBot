import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RoutineRoutePage } from "@/components/routines/routine-page";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ApprovalQueueData, ApprovalSettingsData } from "@/lib/approvals";
import type { BotActivity, BotAttention } from "@/lib/bot-lifecycle/queries";
import type { ChannelSummary } from "@/lib/channels/queries";
import { appConfig } from "@/lib/generated/application-config";
import type { MemoryRecord } from "@/lib/memory";
import {
  isNavigationLink,
  navigationFor,
  sidebarNavigation,
} from "@/lib/navigation";
import type { ProactiveSetting, ProactiveSuggestion } from "@/lib/proactive";
import type { ResponsibilityRecord } from "@/lib/responsibilities";
import type { RoutineRecord } from "@/lib/routines/queries";
import { openfuse } from "@/skins/openfuse";
import {
  chooseBot,
  chosenBotKey,
  forgetChosenBots,
} from "@/skins/openfuse/chosen-bot";
import { OpenFuseFrame } from "@/skins/openfuse/frame";
import {
  centreBot,
  mainChannel,
  statusLine,
  tabFor,
} from "@/skins/openfuse/model";
import { SKINS } from "@/skins/registry";
import {
  LINKED_ACCOUNT_PROVIDERS_PATH,
  LINKED_ACCOUNTS_PATH,
  ME_PATH,
  meBody,
  PREFERENCES_PATH,
} from "./accounts-api";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
import { approvalInboxResponse, approvalWriteResponse } from "./approvals-api";
import { type AppsFixture, answerAppsApi } from "./apps-api";
import {
  activityOf,
  answerBotAttention,
  answerBotsList,
  attentionOf,
  botOperationPath,
} from "./bots-api";
import {
  CONVERSATIONS_PATH,
  conversationOf,
  conversationPage,
  noContent,
  problem,
} from "./conversations-api";
import { MEMORY } from "./learning-api";
import {
  CHECK_IN_ITEMS_PATH,
  CHECK_INS_PATH,
  GOALS_PATH,
  ROUTINES_PATH,
} from "./schedules-api";

/*
 * The OpenFuse frame against OpenBot's own API shapes. Every payload below is what the server's
 * route returns, envelope and all, so the frame reads it through the same query factories the rest
 * of the app uses. What is checked is what a person sees and can reach.
 */

/** The deployment's own name, from brand.yaml. The skin never names itself. */
const PRODUCT = appConfig.brand.productName;

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = globalThis.fetch;
const originalSocket = globalThis.WebSocket;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalSocket;
  window.localStorage.clear();
  forgetChosenBots();
});

const now = new Date().toISOString();
const earlier = new Date(Date.now() - 3_600_000).toISOString();

function agent(
  overrides: Partial<AgentProfile> & { id: string },
): AgentProfile {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    avatarSeed: overrides.id,
    builtIn: true,
    canManage: true,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    hidden: false,
    pinned: false,
    mine: true,
    name: overrides.id,
    roleDescription: "",
    systemOwned: false,
    title: "",
    visibility: "private",
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    ...overrides,
  };
}

function channel(
  overrides: Partial<ChannelSummary> & { id: string; agentIds: string[] },
): ChannelSummary {
  return {
    name: "Conversation",
    threadId: `thread-${overrides.id}`,
    active: true,
    lastMessageAt: earlier,
    summary: null,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: earlier,
    pinned: false,
    lastReadAt: earlier,
    ...overrides,
  };
}

const scout = agent({ id: "scout", name: "Scout", title: "Research" });
// OpenBot's default Bot: `defaultAgentProfile` prefers the picked harness over list order.
const fuse = agent({
  id: "picked-harness",
  packageBotId: "picked-harness",
  name: "Fuse",
  title: "Your helper",
});

const channels = [
  channel({
    id: "c-fuse",
    agentIds: [fuse.id],
    name: "Fuse",
    summary: "Planning the week",
  }),
  channel({
    id: "c-scout",
    agentIds: [scout.id],
    name: "Scout",
    summary: "Competitor notes",
    busy: true,
  }),
  channel({
    id: "g-team",
    agentIds: [fuse.id, scout.id],
    name: "Team",
    summary: "Launch plan",
  }),
];

const inbox: ApprovalQueueData & Partial<ApprovalSettingsData> = {
  enabled: true,
  rules: [],
  teamRules: [],
  questions: [],
  requests: [
    {
      id: "r-pending",
      status: "pending",
      createdAt: now,
      action: {
        botId: fuse.id,
        toolRef: "computer_open_url",
        effect: "read",
        scope: "https://example.com",
        threadId: "thread-c-fuse",
        args: { url: "https://example.com" },
        target: null,
      },
    },
    {
      id: "r-done",
      status: "consumed",
      createdAt: earlier,
      action: {
        botId: fuse.id,
        toolRef: "send_email",
        effect: "write",
        scope: "mail",
        threadId: "thread-c-fuse",
        args: {},
        target: null,
      },
    },
  ],
};

const attention: BotAttention[] = [
  attentionOf(fuse.id, fuse.name, { approvals: 1 }),
  attentionOf(scout.id, scout.name, { unread: 1 }),
];

const activity: BotActivity = activityOf({
  inProgress: [
    {
      id: "a-live",
      kind: "routine",
      title: "Morning briefing",
      detail: "Reading the overnight news",
      status: "running",
      at: now,
      channelId: "c-fuse",
      needsYou: false,
      stoppable: false,
      cancellable: false,
    },
  ],
  scheduled: [],
  completed: [
    {
      id: "a-done",
      kind: "handoff",
      title: "Draft the launch post",
      detail: null,
      status: "succeeded",
      at: earlier,
      channelId: null,
      needsYou: false,
      stoppable: false,
      cancellable: false,
    },
  ],
});

const settings: ProactiveSetting[] = [
  {
    id: "p-fuse",
    botId: fuse.id,
    conversationId: "c-fuse",
    focus: "",
    subject: "",
    sourceLink: null,
    enabled: true,
    intervalMinutes: 240,
    nextRunAt: now,
    lastRunAt: earlier,
    lastStatus: "succeeded",
    lastError: null,
    lastRun: null,
    createdAt: earlier,
    updatedAt: earlier,
  },
];

const suggestions: ProactiveSuggestion[] = [
  {
    id: "s-fuse",
    botId: fuse.id,
    title: "Book a table for Friday dinner",
    detail: "Jamie asked about Friday.\nThe thread is in your inbox.",
    sourceApp: "Gmail",
    sourceRef: "gmail/thread",
    sourceLink: "https://mail.example.com/thread/1",
    pingId: "ping-1",
    checkInId: "p-fuse",
    status: "open",
    deliveredAt: null,
    resolvedAt: null,
    createdAt: now,
  },
  {
    id: "s-scout",
    botId: scout.id,
    title: "Compare pricing pages",
    detail: "A competitor changed theirs.",
    sourceApp: null,
    sourceRef: null,
    sourceLink: null,
    pingId: null,
    checkInId: "p-scout",
    status: "open",
    deliveredAt: null,
    resolvedAt: null,
    createdAt: now,
  },
];

const routines: RoutineRecord[] = [
  {
    id: "rt-1",
    botId: fuse.id,
    schedule: "Every weekday at 9:00",
    cron: "0 9 * * 1-5",
    timezone: "Europe/London",
    instruction: "Send me the headlines",
    title: null,
    conversation: {
      id: "c-fuse",
      name: "Fuse",
      title: "Morning headlines",
      gone: false,
    },
    enabled: true,
    nextRunAt: now,
    lastRun: null,
    goalId: null,
    createdAt: earlier,
  },
];

const responsibilities: ResponsibilityRecord[] = [
  {
    id: "g-1",
    botId: fuse.id,
    conversationId: "c-fuse",
    threadId: "thread-c-fuse",
    title: "Keep my inbox at zero",
    instruction: "Triage new mail each morning",
    successCriteria: "Nothing unread by noon",
    status: "active",
    progress: "Down to 4 unread",
    lastResult: null,
    subscriptions: [],
    recurring: false,
    endsWhenMet: false,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  },
  {
    id: "g-scout",
    botId: scout.id,
    conversationId: "c-scout",
    threadId: "thread-c-scout",
    title: "Watch the competition",
    instruction: "",
    successCriteria: "",
    status: "active",
    progress: "",
    lastResult: null,
    subscriptions: [],
    recurring: false,
    endsWhenMet: false,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  },
];

const memories: MemoryRecord[] = [
  {
    id: "m-1",
    content: "Prefers morning meetings",
    provenance: "You told Fuse",
    sourceId: null,
    enabled: true,
    reviewState: "confirmed",
    formedBy: "person",
    formedByBotId: null,
    sourceApp: null,
    sourceLink: null,
    observedAt: null,
    createdAt: earlier,
    updatedAt: earlier,
  },
];

const plugins: AppsFixture = {
  catalogue: [
    {
      key: "notion",
      title: "Notion",
      vendor: "Notion",
      summary: "Pages and databases",
      docsUrl: "",
      auth: "user-oauth",
      perInstance: false,
    },
    {
      key: "google-drive",
      title: "Google Drive",
      vendor: "Google",
      summary: "Files",
      docsUrl: "",
      auth: "user-oauth",
      perInstance: false,
    },
  ],
  servers: [
    { id: "notion", title: "Notion", provenance: "first-party" },
    { id: "google-drive", title: "Google Drive", provenance: "first-party" },
  ],
  botsMayCallBack: false,
  redirectUri: null,
  composioConfigured: false,
  authorizesPerAction: false,
};

type Call = { method: string; path: string; body: unknown };

function serve(
  options: {
    role?: "admin" | "user";
    userId?: string;
    /** What each Bot waits on the person for, as the server counts it. */
    attention?: BotAttention[];
    /** Fuse's own Activity. */
    activity?: BotActivity;
    /** The Bots the person can reach, when not Scout and Fuse alone. */
    bots?: unknown[];
  } = {},
) {
  const calls: Call[] = [];
  const routes: Record<string, unknown> = {
    [ME_PATH]: meBody({
      user: {
        id: options.userId ?? "u-1",
        email: "alex@example.com",
        name: "Alex Rivera",
        role: options.role ?? "admin",
        onboarding: null,
      },
    }),
    [CONVERSATIONS_PATH]: conversationPage(channels),
    [botOperationPath(fuse.id, "activity")]: options.activity ?? activity,
    [botOperationPath(scout.id, "activity")]: activityOf(),
    [`${CHECK_INS_PATH}?limit=100`]: {
      checkIns: settings,
      allowed: true,
      nextCursor: null,
    },
    [`${CHECK_IN_ITEMS_PATH}?limit=100`]: {
      checkInItems: suggestions,
      nextCursor: null,
    },
    [`${ROUTINES_PATH}?limit=100`]: { routines, nextCursor: null },
    [`${GOALS_PATH}?limit=100`]: { goals: responsibilities, nextCursor: null },
    [`${MEMORY.memories}?limit=100`]: { memories, nextCursor: null },
    "/api/plugins/connections": {
      connections: [{ serverId: "notion", holder: "person" }],
      redirectUri: null,
    },
    [`${LINKED_ACCOUNTS_PATH}?limit=100`]: {
      linkedAccounts: [],
      nextCursor: null,
    },
    [`${LINKED_ACCOUNT_PROVIDERS_PATH}?limit=100`]: {
      linkedAccountProviders: [],
      nextCursor: null,
    },
    [DEPLOYMENT_PATH]: {},
    [PREFERENCES_PATH]: {},
  };
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push({
        method,
        path,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      // A conversation marked read, or saying what it is doing, answers with nothing.
      if (
        method === "POST" &&
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/(mark-read|activity|signal-busy)$/.test(
          path,
        )
      )
        return noContent();
      // The Bots read by id (readBots) are a read, though a POST.
      const bots = answerBotsList(input, init, {
        visible: options.bots ?? [scout, fuse],
        pageSize: 50,
      });
      if (bots) return bots;
      if (method !== "GET")
        return (
          approvalWriteResponse(input, init) ?? Response.json({ ok: true })
        );
      const apps = answerAppsApi(input, init, plugins);
      if (apps) return apps;
      const waiting = answerBotAttention(input, init, {
        bots: options.attention ?? attention,
      });
      if (waiting) return waiting;
      const detail = path.match(
        /^\/api\/v2\/organizations\/default\/conversations\/([^/?]+)$/,
      );
      if (detail) {
        const found = channels.find((row) => row.id === detail[1]);
        return found
          ? Response.json({ conversation: conversationOf(found) })
          : problem(404, "Couldn't find that conversation.");
      }
      const approvals = approvalInboxResponse(input, inbox);
      if (approvals) return approvals;
      if (path in routes) return Response.json(routes[path]);
      return Response.json({ error: "Not here" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  // A socket that never opens: the roster is then exactly what the API returned.
  globalThis.WebSocket = class {
    close() {}
  } as unknown as typeof WebSocket;
  return calls;
}

/** The page under the frame. OpenBot's own pages are stood in for by their path. */
function Page() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  return <p data-testid="page">OpenBot page {pathname}</p>;
}

function renderAt(path: string) {
  const root = createRootRoute({ component: Outlet });
  const app = createRoute({
    getParentRoute: () => root,
    id: "app",
    component: () => (
      <OpenFuseFrame>
        <Outlet />
      </OpenFuseFrame>
    ),
  });
  const skinScreen = createRoute({
    getParentRoute: () => app,
    path: "/s/$screen",
    component: function SkinScreen() {
      // The same lookup `/s/$screen` makes for the active skin.
      const { screen: key } = skinScreen.useParams();
      const Screen = openfuse.screens?.[key];
      return Screen ? <Screen /> : <Page />;
    },
  });
  const channelRoute = createRoute({
    getParentRoute: () => app,
    path: "/channel/$channelId",
    component: Page,
  });
  const anything = createRoute({
    getParentRoute: () => app,
    path: "$",
    component: Page,
  });
  const home = createRoute({
    getParentRoute: () => app,
    path: "/",
    component: Page,
  });
  // A routine's own page, which its row on Routines links to, drawn in the frame as the app does.
  const routinePage = createRoute({
    getParentRoute: () => app,
    path: "/routines/schedules/$routineId",
    component: function RoutineScreen() {
      const { routineId } = routinePage.useParams();
      return <RoutineRoutePage routineId={routineId} />;
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([
      app.addChildren([home, skinScreen, channelRoute, routinePage, anything]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

/*
 * Testing Library's `screen` binds to the document that existed when it was imported, which is
 * before `beforeAll` registers happy-dom; this binds to the document of the moment instead.
 */
const page = () => within(document.body);

const hrefOf = (name: string | RegExp) =>
  page().getByRole("link", { name }).getAttribute("href");

async function openMenu() {
  fireEvent.click(
    await page().findByRole("button", { name: "Open conversations and menu" }),
  );
  return page().findByRole("dialog");
}

describe("OpenFuse is a registered skin with its own frame", () => {
  test("the registry hands OpenBot the frame and the three skin screens", () => {
    expect(SKINS.openfuse.Frame).toBe(OpenFuseFrame);
    // Apps is OpenBot's own Connections page, so the skin adds three screens, not four.
    expect(Object.keys(SKINS.openfuse.screens ?? {}).sort()).toEqual([
      "activity",
      "goals",
      "ideas",
    ]);
  });
});

describe("the frame", () => {
  test("centres OpenBot's default Bot, with what it is waiting on", async () => {
    serve();
    renderAt("/connections");
    const centre = await page().findByRole("button", {
      name: /^Fuse, Ready to review · 1 approval\. Switch Bot$/,
    });
    expect(centre.textContent).toContain("Fuse");
    expect(page().getByTestId("openfuse-status").textContent).toBe(
      "Ready to review · 1 approval",
    );
    // The bell carries the one pending approval.
    expect(
      page().getByRole("button", { name: "Needs you, 1 waiting" }),
    ).toBeTruthy();
  });

  /*
   * The bell counted the approval inbox its own way, so a task that couldn't finish was in
   * OpenBot's Bots badge and not on the bell. It shows OpenBot's count.
   */
  test("the bell says the same number as OpenBot's Bots badge, tasks included", async () => {
    serve({
      attention: [
        attentionOf(fuse.id, fuse.name, {
          approvals: 1,
          tasks: { needsInput: 0, ready: 0, failed: 1 },
        }),
        attentionOf(scout.id, scout.name, { unread: 1 }),
      ],
    });
    renderAt("/connections");
    expect(
      await page().findByRole("button", { name: "Needs you, 2 waiting" }),
    ).toBeTruthy();
    expect(
      page().getAllByRole("img", { name: "2 things need you" }).length,
    ).toBeGreaterThan(0);
  });

  /*
   * The bell's number counted a hand-off that ran out of tries, and its sheet listed only questions
   * and approvals, so it said 2 over one row. Every thing the number counts is a row.
   */
  test("the bell lists every thing its number counts, a stalled hand-off included", async () => {
    serve({
      attention: [
        attentionOf(fuse.id, fuse.name, { approvals: 1, handoffs: 1 }),
        attentionOf(scout.id, scout.name, { unread: 1 }),
      ],
      activity: activityOf({
        inProgress: [
          {
            id: "hop-stalled",
            kind: "handoff",
            title: "Book the venue for Friday",
            detail: "Delegated to Scout",
            status: "failed",
            at: now,
            channelId: "c-fuse",
            needsYou: true,
            stoppable: false,
            cancellable: false,
          },
        ],
      }),
    });
    renderAt("/connections");
    fireEvent.click(
      await page().findByRole("button", { name: "Needs you, 2 waiting" }),
    );
    const sheet = await page().findByRole("dialog");
    expect(
      await within(sheet).findByText("Book the venue for Friday"),
    ).toBeTruthy();
    // And the approval beside it: two rows under a 2.
    expect(within(sheet).getByText("Fuse wants to open url")).toBeTruthy();
  });

  test("a one-to-one conversation puts its own Bot at the centre", async () => {
    serve();
    renderAt("/channel/c-scout");
    await page().findByRole("button", { name: /^Scout, .*Switch Bot$/ });
    // Scout has a turn running in its channel; the line says so.
    await waitFor(() =>
      expect(page().getByTestId("openfuse-status").textContent).toBe(
        "Working on Competitor notes…",
      ),
    );
    expect(page().getByTestId("page").textContent).toBe(
      "OpenBot page /channel/c-scout",
    );
  });

  test("the five tabs lead to OpenBot's chat and the skin's own screens", async () => {
    serve();
    renderAt("/s/goals");
    const nav = await page().findByRole("navigation", { name: PRODUCT });
    const tabs = within(nav);
    // Chat is the centre Bot's main chat: its one-to-one conversation.
    await waitFor(() =>
      expect(
        tabs.getByRole("link", { name: "Chat" }).getAttribute("href"),
      ).toBe("/channel/c-fuse"),
    );
    expect(
      tabs.getByRole("link", { name: "Activity" }).getAttribute("href"),
    ).toBe("/s/activity");
    expect(tabs.getByRole("link", { name: "Ideas" }).getAttribute("href")).toBe(
      "/s/ideas",
    );
    expect(
      tabs.getByRole("link", { name: "Routines" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(
      tabs.getByRole("link", { name: "Connectors" }).getAttribute("href"),
    ).toBe("/connections");
  });

  test.each([
    ["/s/activity", "Activity"],
    ["/s/ideas", "Ideas"],
    ["/s/goals", "Routines"],
    ["/connections", "Connectors"],
    ["/channel/c-fuse", "Chat"],
    ["/routines", null],
    ["/settings/approvals", null],
    ["/bots/scout/setup", null],
    ["/capabilities/memory", null],
  ])("on %s the current tab is %s", async (path, current) => {
    serve();
    renderAt(path);
    const nav = await page().findByRole("navigation", { name: PRODUCT });
    await within(nav).findByRole("link", { name: "Chat" });
    const marked = within(nav)
      .getAllByRole("link")
      .filter((link) => link.getAttribute("aria-current") === "page")
      .map((link) => link.getAttribute("aria-label"));
    expect(marked).toEqual(current ? [current] : []);
  });

  test.each([
    ["/s/goals", "column"],
    ["/connections", "column"],
    ["/channel/c-fuse", "column"],
    // The Bot's computer open beside the conversation needs OpenBot's own width.
    ["/channel/c-fuse?watch=true", "page"],
    ["/channel/c-fuse?settings=true", "page"],
    ["/bots/scout/setup", "page"],
    ["/routines", "page"],
  ])("%s is drawn at the %s width", async (path, width) => {
    serve();
    renderAt(path);
    await page().findByRole("navigation", { name: PRODUCT });
    expect(
      document
        .querySelector(".openfuse-stage")
        ?.getAttribute("data-openfuse-width"),
    ).toBe(width);
  });

  test("the chosen Bot is remembered per person, not per machine", async () => {
    serve({ userId: "u-1" });
    renderAt("/s/activity");
    fireEvent.click(await page().findByRole("button", { name: /Switch Bot$/ }));
    fireEvent.click(
      within(await page().findByRole("dialog")).getByRole("button", {
        name: /Scout/,
      }),
    );
    await page().findByRole("button", { name: /^Scout, / });
    expect(window.localStorage.getItem(chosenBotKey("u-1"))).toBe(scout.id);
    cleanup();
    // The next person on this browser starts from OpenBot's default Bot.
    forgetChosenBots();
    serve({ userId: "u-2" });
    renderAt("/s/activity");
    await page().findByRole("button", { name: /^Fuse, / });
    expect(window.localStorage.getItem(chosenBotKey("u-2"))).toBeNull();
  });

  test("with hundreds of Bots the sheet lists a page, keeps the centre first, and finds a Bot past the first page by typing", async () => {
    const many = [
      fuse,
      scout,
      ...Array.from({ length: 240 }, (_, index) => {
        const n = String(index + 1).padStart(3, "0");
        return agent({ id: `bot-${n}`, name: `Helper ${n}`, title: "Helps" });
      }),
      agent({ id: "zephyr", name: "Zephyr", title: "Forecasts" }),
    ];
    serve({ userId: "u-1", bots: many });
    renderAt("/s/activity");
    fireEvent.click(await page().findByRole("button", { name: /Switch Bot$/ }));
    const sheet = await page().findByRole("dialog");
    const rows = () =>
      within(sheet)
        .queryAllByRole("button", { pressed: false })
        .concat(within(sheet).queryAllByRole("button", { pressed: true }))
        .filter((row) => row.hasAttribute("aria-pressed"));
    // A page and the centre, never every Bot.
    await waitFor(() => expect(rows().length).toBeGreaterThan(5));
    expect(rows().length).toBeLessThanOrEqual(22);
    expect(
      within(sheet).getByRole("button", { name: /^Fuse/, pressed: true }),
    ).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: /^Zephyr/ })).toBeNull();
    expect(
      within(sheet).getByRole("button", { name: "Show more" }),
    ).toBeTruthy();

    await userEvent
      .setup({ document })
      .type(
        within(sheet).getByRole("searchbox", { name: "Search your Bots" }),
        "zeph",
      );
    const zephyr = await within(sheet).findByRole(
      "button",
      { name: /^Zephyr/ },
      { timeout: 2000 },
    );
    fireEvent.click(zephyr);
    await page().findByRole("button", { name: /^Zephyr, / });
    expect(window.localStorage.getItem(chosenBotKey("u-1"))).toBe("zephyr");
  });

  test("a Bot chosen while the skin was called OpenMuse is still at the centre", async () => {
    window.localStorage.setItem("openmuse-bot:u-1", scout.id);
    forgetChosenBots();
    serve({ userId: "u-1" });
    renderAt("/s/activity");
    await page().findByRole("button", { name: /^Scout, / });
  });

  test("Chat opens a new conversation with a Bot that has none yet", async () => {
    serve();
    chooseBot("u-1", scout.id);
    const roster = channels.filter((row) => row.id !== "c-scout");
    globalThis.fetch = (() => {
      const real = globalThis.fetch;
      return Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) =>
          String(input) === CONVERSATIONS_PATH
            ? Promise.resolve(Response.json(conversationPage(roster)))
            : real(input, init),
        { preconnect: originalFetch.preconnect },
      );
    })();
    renderAt("/s/ideas");
    const nav = await page().findByRole("navigation", { name: PRODUCT });
    await page().findByRole("button", { name: /^Scout, / });
    await waitFor(() =>
      expect(
        within(nav).getByRole("link", { name: "Chat" }).getAttribute("href"),
      ).toBe("/channel/new?agent=scout"),
    );
  });
});

describe("the frame wears the deployment's brand, not the skin's name", () => {
  /** Everything a person can read or hear: the text, and every name, label and alt text. */
  function readable() {
    const attributes = [...document.body.querySelectorAll("*")].flatMap(
      (element) =>
        ["aria-label", "alt", "title", "placeholder"]
          .map((name) => element.getAttribute(name))
          .filter((value): value is string => Boolean(value)),
    );
    return [document.body.textContent ?? "", ...attributes].join("\n");
  }

  function capybaras() {
    return [...document.body.querySelectorAll("img")].filter((image) =>
      /capybara|mascot/i.test(
        `${image.getAttribute("src")} ${image.getAttribute("alt")}`,
      ),
    );
  }

  test.each([
    "/",
    "/channel/c-fuse",
    "/s/activity",
    "/s/ideas",
    "/s/goals",
    "/connections",
  ])(
    "%s shows the deployment's name, never the skin's name, and no capybara",
    async (path) => {
      serve();
      renderAt(path);
      // The tab bar is named for the deployment, and so is the menu.
      await page().findByRole("navigation", { name: PRODUCT });
      const menu = within(await openMenu());
      expect(menu.getByRole("heading", { name: PRODUCT })).toBeTruthy();
      await menu.findByText("Planning the week");
      expect(readable()).toContain(PRODUCT);
      expect(readable()).not.toMatch(/open[fm]use/i);
      expect(capybaras()).toEqual([]);
    },
  );

  test("the centre Bot is drawn with its own OpenBot avatar", async () => {
    serve();
    renderAt("/connections");
    const centre = await page().findByRole("button", { name: /Switch Bot$/ });
    // AbstractAvatar names the drawing after the Bot, as on its OpenBot page.
    expect(within(centre).getByRole("img", { name: "Fuse" })).toBeTruthy();
    expect(capybaras()).toEqual([]);
  });

  test("with no Bot yet, the deployment's name and mark stand at the centre", async () => {
    serve();
    const real = globalThis.fetch;
    globalThis.fetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const bots = answerBotsList(input, init, { visible: [] });
        return bots ? Promise.resolve(bots) : real(input, init);
      },
      { preconnect: originalFetch.preconnect },
    );
    renderAt("/s/activity");
    const centre = await page().findByRole("button", { name: "Choose a Bot" });
    await waitFor(() => expect(centre.textContent).toContain(PRODUCT));
    expect(readable()).not.toMatch(/open[fm]use/i);
    expect(capybaras()).toEqual([]);
  });
});

describe("every OpenBot surface stays reachable", () => {
  // A row's name is its title and then its one line of detail, so each is matched from its start.
  const surfaces: [RegExp, string][] = [
    [/^Main chat/, "/channel/c-fuse"],
    [/^New chat$/, "/channel/new?agent=picked-harness"],
    [/^New group$/, "/channel/new"],
    [/^Home$/, "/"],
    // OpenBot's own destinations, from the shared navigation list its sidebar draws.
    [/^Bots$/, "/bots"],
    [/^Plugins$/, "/connections"],
    [/^Admin$/, "/admin"],
    [/^Settings$/, "/settings"],
  ];

  test("the menu reaches the shared sidebar destinations, conversations and groups", async () => {
    serve({ role: "admin" });
    renderAt("/s/activity");
    const menu = within(await openMenu());
    await menu.findByText("Planning the week");
    for (const [name, href] of surfaces) {
      expect([
        String(name),
        menu.getByRole("link", { name }).getAttribute("href"),
      ]).toEqual([String(name), href]);
    }
    expect(
      menu
        .getByRole("link", { name: /Planning the week/ })
        .getAttribute("href"),
    ).toBe("/channel/c-fuse");
    expect(
      menu.getByRole("link", { name: /Competitor notes/ }).getAttribute("href"),
    ).toBe("/channel/c-scout");
    expect(
      menu.getByRole("link", { name: /Launch plan/ }).getAttribute("href"),
    ).toBe("/group/g-team");
  });

  test.each(["admin", "user"] as const)(
    "the menu draws the shared sidebar destinations for a %s",
    async (role) => {
      serve({ role });
      renderAt("/s/goals");
      const menu = within(await openMenu());
      await menu.findByRole("link", { name: /^Settings$/ });
      for (const item of sidebarNavigation(navigationFor(role)).filter(
        isNavigationLink,
      )) {
        expect(
          menu
            .getByRole("link", { name: new RegExp(`^${item.label}$`) })
            .getAttribute("href"),
        ).toBe(item.to);
      }
    },
  );

  test("Admin is offered only to administrators", async () => {
    serve({ role: "user" });
    renderAt("/s/activity");
    const menu = within(await openMenu());
    await menu.findByRole("link", { name: /^Settings$/ });
    expect(menu.queryByRole("link", { name: /^Admin$/ })).toBeNull();
  });

  test.each([
    "/",
    "/channel/c-fuse",
    "/s/activity",
    "/s/ideas",
    "/s/goals",
    "/connections",
    "/bots/scout/setup",
  ])("Settings is one tap behind the menu on %s", async (path) => {
    serve();
    const router = renderAt(path);
    const menu = within(await openMenu());
    const settings = await menu.findByRole("link", { name: /^Settings$/ });
    expect(settings.getAttribute("href")).toBe("/settings");
    fireEvent.click(settings);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/settings"),
    );
  });

  test("the Bot switcher reaches each Bot's page, the roster and a new Bot", async () => {
    serve();
    renderAt("/connections");
    fireEvent.click(await page().findByRole("button", { name: /Switch Bot$/ }));
    const sheet = within(await page().findByRole("dialog"));
    expect(hrefOf(/^Fuse's page/)).toBe("/bots/picked-harness");
    expect(
      sheet.getByRole("link", { name: /^All Bots/ }).getAttribute("href"),
    ).toBe("/bots");
    expect(
      sheet.getByRole("link", { name: /^New Bot/ }).getAttribute("href"),
    ).toBe("/bots?new=true");
    // A Bot that is waiting on the person says so; one with only unread messages does not.
    expect(sheet.getByText("Needs you · 1 approval")).toBeTruthy();
    expect(sheet.getByText("1 unread")).toBeTruthy();
    expect(sheet.queryByText(/Needs you · 1 unread/)).toBeNull();
    // Choosing Scout moves it to the centre.
    fireEvent.click(sheet.getByRole("button", { name: /Scout/ }));
    await page().findByRole("button", { name: /^Scout, / });
  });
});

describe("each tab is OpenBot's own sections for the centre Bot", () => {
  test("Activity shows what the Bot waits on you for, and its work", async () => {
    serve();
    renderAt("/s/activity");
    // OpenBot's Needs you section, under the Bot's name, with its approval's details always shown.
    expect(await page().findByText("Open url")).toBeTruthy();
    expect(page().getAllByText("Fuse").length).toBeGreaterThan(0);
    // Labelled, as the card in OpenBot lists what it would send: the URL is the target and the value.
    expect(page().getByText("URL")).toBeTruthy();
    expect(page().getAllByText("https://example.com").length).toBe(2);
    // OpenBot's activity sections for the Bot.
    expect(await page().findByText("Morning briefing")).toBeTruthy();
    expect(page().getByText("Draft the launch post")).toBeTruthy();
    expect(page().getByRole("heading", { name: "Working" })).toBeTruthy();
    expect(page().getByRole("heading", { name: "Done" })).toBeTruthy();
    // What waits on the person is on the board above, once.
    expect(page().getAllByRole("heading", { name: "Needs you" }).length).toBe(
      1,
    );
  });

  test("Ideas shows only the centre Bot's suggestions and starts one through OpenBot", async () => {
    const calls = serve();
    renderAt("/s/ideas");
    expect(
      await page().findByText("Book a table for Friday dinner"),
    ).toBeTruthy();
    expect(page().queryByText("Compare pricing pages")).toBeNull();
    // OpenBot's own check-ins section for the Bot sits under the suggestions.
    expect(page().getByRole("heading", { name: "Proactivity" })).toBeTruthy();
    fireEvent.click(page().getByRole("button", { name: "Work on it" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "POST" &&
            call.path === `${CHECK_IN_ITEMS_PATH}/s-fuse/work-on`,
        ),
      ).toBe(true),
    );
  });

  test("Routines shows the centre Bot's routines and goals in one list", async () => {
    serve();
    renderAt("/s/goals");
    expect(await page().findByText("Send me the headlines")).toBeTruthy();
    expect(await page().findByText("Keep my inbox at zero")).toBeTruthy();
    expect(page().queryByText("Watch the competition")).toBeNull();
  });

  test("a routine is paused from Routines through OpenBot's own switch", async () => {
    const calls = serve();
    renderAt("/s/goals");
    // The switch is on the routine's page, opened from its row.
    fireEvent.click(
      (await page().findByText("Send me the headlines")).closest(
        "a",
      ) as HTMLElement,
    );
    fireEvent.click(
      await within(document.body).findByRole("switch", {
        name: "Turn on the routine scheduled Every weekday at 9:00",
      }),
    );
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        path: `${ROUTINES_PATH}/rt-1/pause`,
        body: undefined,
      }),
    );
  });

  test("the bell lists what is waiting and decides through OpenBot's approvals", async () => {
    const calls = serve();
    renderAt("/s/goals");
    fireEvent.click(
      await page().findByRole("button", { name: "Needs you, 1 waiting" }),
    );
    const sheet = within(await page().findByRole("dialog"));
    expect(await sheet.findByText("Fuse wants to open url")).toBeTruthy();
    // What it will send is always on screen, as in OpenBot.
    expect(sheet.getByText("URL")).toBeTruthy();
    expect(sheet.getAllByText("https://example.com").length).toBe(2);
    expect(sheet.queryByText(/send email/)).toBeNull();
    fireEvent.click(sheet.getByRole("button", { name: "Allow once" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        path: "/api/v2/organizations/default/people/me/approvals/r-pending/decide",
        body: { decision: "allow_once" },
      }),
    );
  });
});

describe("the rules the frame runs on", () => {
  test("the centre follows the conversation, then the choice, then OpenBot's default", () => {
    const agents = [scout, fuse];
    expect(centreBot(agents, null, undefined)?.id).toBe(fuse.id);
    expect(centreBot(agents, scout.id, undefined)?.id).toBe(scout.id);
    expect(centreBot(agents, fuse.id, scout.id)?.id).toBe(scout.id);
    expect(centreBot(agents, "deleted-bot", undefined)?.id).toBe(fuse.id);
    expect(centreBot([], null, undefined)).toBeUndefined();
  });

  test("a group is never a Bot's main chat", () => {
    expect(mainChannel(fuse.id, channels)?.id).toBe("c-fuse");
    expect(mainChannel("nobody", channels)).toBeUndefined();
    expect(
      mainChannel(
        fuse.id,
        channels.filter((row) => row.id !== "c-fuse"),
      ),
    ).toBeUndefined();
  });

  test("only a tab's own screen lights that tab", () => {
    expect(tabFor("/")).toBe("chat");
    expect(tabFor("/channel/new")).toBe("chat");
    expect(tabFor("/group/g-team")).toBe("chat");
    expect(tabFor("/s/activity")).toBe("activity");
    expect(tabFor("/s/ideas")).toBe("ideas");
    expect(tabFor("/s/goals")).toBe("goals");
    expect(tabFor("/connections")).toBe("apps");
    expect(tabFor("/connections/notion")).toBe("apps");
    expect(tabFor("/routines")).toBeNull();
    expect(tabFor("/settings/approvals")).toBeNull();
    expect(tabFor("/bots/scout/setup")).toBeNull();
    expect(tabFor("/capabilities/skills")).toBeNull();
    expect(tabFor("/s/apps")).toBeNull();
  });

  test("something waiting on the person outranks work in progress", () => {
    const busy = [
      channel({ id: "x", agentIds: ["b"], busy: true, summary: "Report" }),
    ];
    const base = attentionOf("b", "B");
    expect(
      statusLine({ attention: undefined, channels: busy, agentId: "b" }),
    ).toBe("Working on Report…");
    expect(
      statusLine({
        attention: { ...base, questions: 2 },
        channels: busy,
        agentId: "b",
      }),
    ).toBe("Needs your input · 2 questions");
    expect(
      statusLine({
        attention: { ...base, approvals: 1 },
        channels: busy,
        agentId: "b",
      }),
    ).toBe("Ready to review · 1 approval");
    expect(
      statusLine({
        attention: { ...base, paused: true },
        channels: [],
        agentId: "b",
      }),
    ).toBe("Paused");
    expect(statusLine({ attention: base, channels: [], agentId: "b" })).toBe(
      "Ready when you are",
    );
  });
});
