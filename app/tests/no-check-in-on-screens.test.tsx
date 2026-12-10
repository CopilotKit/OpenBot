import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { BotNeedsYou, NeedsYouBoard } from "@/components/needs-you/board";
import { RoutinesList } from "@/components/routines/routines-list";
import { CheckInRoutePage } from "@/components/suggestions/check-in-page";
import { ProactiveResearchSettings } from "@/components/suggestions/proactive-panel";
import { authKeys } from "@/lib/auth/queries";
import { ActiveBotProvider, useActiveBot } from "@/lib/copilot/active-bot";
import { CheckInOfferCard } from "@/lib/copilot/check-in-offer-tool";
import { deploymentKeys } from "@/lib/deployment/queries";
import type {
  BotCheckInMetrics,
  CheckInMetrics,
} from "@/lib/enterprise/queries";
import { queryClient } from "@/query-client";
import { CheckInsPage } from "@/routes/_authed/admin/proactive";
import { Route as NotificationsRoute } from "@/routes/_authed/settings/notifications";
import { routeTree } from "@/routeTree.gen";
import { PREFERENCES_PATH, preferencesResponse } from "./accounts-api";
import { overviewResponse } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotAttention, answerBotsList, botPath } from "./bots-api";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  TASKS_PATH,
} from "./conversations-api";
import { notificationsResponse } from "./notifications-api";
import {
  answerScheduleLists,
  CHECK_IN_USAGE_PATH,
  pathOf,
} from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Proactivity, in every screen: the product calls a Bot looking on its own Proactivity, one thing it
 * watches a proactive check, and one look a check. The API keeps its check-in names, and so does the
 * old address of a proactive check's page, which still opens.
 *
 * This walks the screens a person reaches for it, against a fake of OpenBot's API at the fetch
 * boundary, and reads everything each one shows a person: its text, and the names it gives its
 * controls (aria-label, title, placeholder, alt). None may say check-in. Each screen is also asked for
 * the Proactivity name it now carries, by role where it has one, so an empty screen can't pass.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  window.localStorage.clear();
});

/**
 * The old word, as a noun ("check-in", "Check-ins", "check in" before for/on) or as the verb a Bot
 * did ("checks in", "checked in", "checking in"). "Next check in 45 minutes" is a check, then when,
 * and is allowed.
 */
const OLD_WORD =
  /\bcheck-ins?\b|\bcheck(?:s|ed|ing) in\b|\bcheck in (?:on|for|with)\b/i;

/** Every string the screen shows a person, including what a screen reader says for its controls. */
function shownWords(): string[] {
  const words = [document.body.textContent ?? ""];
  for (const element of document.body.querySelectorAll("*"))
    for (const name of ["aria-label", "title", "placeholder", "alt"]) {
      const value = element.getAttribute(name);
      if (value) words.push(value);
    }
  return words;
}

function expectNoCheckIn() {
  const found = shownWords().filter((words) => OLD_WORD.test(words));
  expect(found.map((words) => words.match(OLD_WORD)?.[0])).toEqual([]);
}

const now = new Date().toISOString();

const checkIn = (overrides: Record<string, unknown> = {}) => ({
  id: "watch-inbox",
  botId: "inbox",
  conversationId: "own-inbox",
  focus: "Questions waiting on me",
  subject: "",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 60,
  nextRunAt: new Date(Date.now() + 45 * 60_000).toISOString(),
  lastRunAt: now,
  lastStatus: "idle",
  lastError: null,
  createdAt: now,
  updatedAt: now,
  lastRun: {
    outcome: "skipped",
    trigger: "schedule",
    skipReason: "capped",
    why: "This Bot used all its checks for today.",
    itemsRaised: 0,
    startedAt: now,
    finishedAt: now,
  },
  ...overrides,
});

const item = {
  id: "found-1",
  botId: "inbox",
  title: "Send Dana the Q3 numbers",
  detail: "Dana asked for the Q3 numbers by Friday.",
  sourceApp: "Gmail",
  sourceRef: "gmail/message/1",
  sourceLink: "https://mail.example.com/1",
  pingId: "ping-1",
  createdAt: now,
};

const skipped = {
  off_admin: 1,
  off_person: 1,
  paused: 1,
  capped: 1,
  unreachable: 1,
  no_sources: 1,
  busy: 1,
};

const inboxMetrics: BotCheckInMetrics = {
  botId: "inbox",
  name: "Inbox Bot",
  avatarSeed: "inbox",
  peopleOn: 3,
  runs: { quiet: 40, raised: 5, failed: 1, skipped },
  items: { raised: 6, started: 3, hidden: 1, cleared: 1, open: 1 },
  acceptance: 0.75,
  pinged: 4,
};

/** The person's own conversation with the Inbox Bot, where it watches from. */
const ownConversation = {
  id: "own-inbox",
  name: "Inbox",
  agentIds: ["inbox"],
  threadId: "thread-own-inbox",
  active: true,
  lastMessageAt: now,
  summary: "Inbox",
  lastMessage: null,
  lastMessageAgentId: null,
  createdAt: now,
  pinned: false,
  lastReadAt: now,
  task: false,
};

/** What the fake server holds for one screen. */
type Served = {
  checkIns?: unknown[];
  allowed?: boolean;
  proactive?: "on" | "off";
  items?: unknown[];
};

function serving(served: Served = {}) {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const path = pathOf(input);
    const method = init?.method ?? "GET";
    if (method !== "GET" && !path.endsWith("/bots/read"))
      return Response.json({}, { status: 200 });
    if (url === PREFERENCES_PATH)
      return preferencesResponse({
        preferences: {
          messageListEmphasis: "thread",
          selfHostBannerDismissed: true,
          narration: null,
          skin: "openbot",
          proactive: served.proactive ?? "on",
        },
      });
    const schedules = answerScheduleLists(input, init, {
      checkIns: served.checkIns ?? [],
      allowed: served.allowed ?? true,
      checkInItems: served.items ?? [],
    });
    if (schedules) return schedules;
    if (path.startsWith(CHECK_IN_USAGE_PATH)) {
      const body: CheckInMetrics = {
        days: 7,
        dailyRuns: 24,
        bots: [inboxMetrics],
        pings: { sent: 4, itemsPerPing: 1.5 },
      };
      return Response.json(body);
    }
    const overview = overviewResponse(url, {
      capabilities: [
        {
          capability: "proactive",
          title: "Proactivity",
          description:
            "Bots check people's apps in the background and tell them when something needs them.",
          default: true,
          organization: null,
          roles: {},
          groups: {},
        },
      ],
      settings: {
        ssoRequired: false,
        actionRecording: false,
        inactiveComputerDays: 30,
        modelAllowlist: { enabled: false, models: [] },
        mcpAllowlist: { enabled: false, servers: [] },
        skillSharing: false,
        proactiveDailyRuns: 24,
      },
      groups: [],
      network: [],
      defaultDestinations: [],
      mcpServers: [],
      builtInModel: "openai/gpt-5.6-terra",
      scim: {
        configured: false,
        connectionId: "directory",
        baseUrl: null,
        rotating: false,
      },
      otel: { configured: false },
      actionRecordRetentionDays: 90,
    });
    if (overview) return overview;
    if (path === CONVERSATIONS_PATH)
      return Response.json(conversationPage([ownConversation]));
    if (path === TASKS_PATH)
      return Response.json({ tasks: [], nextCursor: null });
    if (url === botPath("inbox"))
      return Response.json({ bot: { id: "inbox", name: "Inbox Bot" } });
    const approvals = approvalInboxResponse(url, {
      enabled: true,
      rules: [],
      teamRules: [],
      requests: [],
      questions: [],
    });
    if (approvals) return approvals;
    const waiting = answerBotAttention(input, init, { bots: [] });
    if (waiting) return waiting;
    const bots = answerBotsList(input, init, {
      visible: [{ id: "inbox", name: "Inbox Bot", mine: true }],
      hidden: [],
    });
    if (bots) return bots;
    const notifications = notificationsResponse(method, url, {});
    if (notifications) return notifications;
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

/** An empty cache with the signed-in admin, as each screen starts. */
function fresh() {
  queryClient.clear();
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "alice",
    email: "alice@example.com",
    name: "Alice",
    role: "admin",
  });
  // The team edition, where Admin's Proactivity section has its switch and its limit.
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
}

beforeEach(fresh);

/** One screen at "/", with the addresses its links and back buttons name. */
async function screen(node: ReactNode, at = "/") {
  const root = createRootRoute({ component: Outlet });
  const page = (path: string, component: () => ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [at] }),
    routeTree: root.addChildren([
      page("/", () => node),
      page("/channel/$channelId", () => node),
      page("/routines", () => null),
      page("/routines/check-ins/$checkInId", () => null),
      page("/bots/$agentId", () => null),
      page("/bots/$agentId/proactivity", () => null),
      page("/settings/notifications", () => null),
      page("/admin/permissions", () => null),
    ]),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <ActiveBotProvider>
        <RouterProvider router={router as never} />
      </ActiveBotProvider>
    </QueryClientProvider>,
  );
}

test("Settings → Notifications: the Proactivity section and its switch", async () => {
  serving();
  const Page = NotificationsRoute.options.component as ComponentType;
  const view = await screen(<Page />);
  expect(
    await view.findByRole("switch", { name: "Proactivity for all your Bots" }),
  ).toBeTruthy();
  expect(view.getByRole("heading", { name: "Proactivity" })).toBeTruthy();
  expectNoCheckIn();
});

test("Admin → Proactivity: Proactivity for everybody, the daily limit, how it went, and one Bot's breakdown", async () => {
  serving();
  const view = await screen(<CheckInsPage />);
  expect(
    await view.findByRole("switch", { name: "Proactivity for everybody" }),
  ).toBeTruthy();
  expect(
    view.getByRole("heading", { name: "How proactivity went" }),
  ).toBeTruthy();
  await view.findByText("Inbox Bot");
  expectNoCheckIn();

  // The daily limit, opened.
  fireEvent.click(view.getByText("Daily limit"));
  await within(document.body).findByRole("dialog");
  expectNoCheckIn();
  fireEvent.click(
    within(document.body).getByRole("button", { name: "Cancel" }),
  );
  await waitFor(() =>
    expect(within(document.body).queryByRole("dialog")).toBeNull(),
  );

  // One Bot's breakdown, every skip reason counted.
  fireEvent.click(view.getByText("Inbox Bot"));
  const breakdown = await within(document.body).findByRole("dialog");
  expect(
    within(breakdown).getByRole("heading", { name: "Checks" }),
  ).toBeTruthy();
  expectNoCheckIn();
});

test("a Bot's Proactivity: its row, off for all its Bots, and Turn on proactivity", async () => {
  serving({ checkIns: [checkIn()] });
  const watching = await screen(<ProactiveResearchSettings agentId="inbox" />);
  await watching.findByRole("link", { name: /Inbox Bot/ });
  expect(watching.getByRole("heading", { name: "Proactivity" })).toBeTruthy();
  expectNoCheckIn();
  cleanup();

  fresh();
  serving({ checkIns: [checkIn()], proactive: "off" });
  const off = await screen(<ProactiveResearchSettings agentId="inbox" />);
  await off.findByText(/You turned off proactivity for all your Bots/);
  expectNoCheckIn();
  cleanup();

  fresh();
  serving({ checkIns: [] });
  const none = await screen(<ProactiveResearchSettings agentId="inbox" />);
  const turnOn = await none.findAllByRole("button", {
    name: "Turn on proactivity",
  });
  fireEvent.click(turnOn[0] as HTMLElement);
  const dialog = await within(document.body).findByRole("dialog");
  expect(
    within(dialog).getByRole("heading", { name: "Turn on proactivity" }),
  ).toBeTruthy();
  expectNoCheckIn();
});

test("a proactive check's own page, its Remove, and one that isn't there", async () => {
  serving({ checkIns: [checkIn({ subject: "Your inbox" })] });
  const view = await screen(<CheckInRoutePage checkInId="watch-inbox" />);
  expect(
    await view.findByRole("switch", { name: "Proactivity on" }),
  ).toBeTruthy();
  expectNoCheckIn();
  fireEvent.click(
    view.getByRole("button", { name: /^Remove proactive check/ }),
  );
  const confirm = await within(document.body).findByRole("dialog");
  expect(
    within(confirm).getByRole("heading", {
      name: "Remove this proactive check?",
    }),
  ).toBeTruthy();
  expectNoCheckIn();
  cleanup();

  fresh();
  serving({ checkIns: [] });
  const gone = await screen(<CheckInRoutePage checkInId="removed" />);
  await gone.findByText("This proactive check isn't here");
  expectNoCheckIn();
});

test("a Bot's Routines leave its proactive checks to its Proactivity tab, and point there", async () => {
  serving({ checkIns: [checkIn({ subject: "Your inbox" })] });
  const view = await screen(<RoutinesList agentId="inbox" />);
  const pointer = (await view.findByText("Proactivity")).closest(
    "a",
  ) as HTMLElement;
  expect(pointer.getAttribute("href")).toBe("/bots/inbox/proactivity");
  // Said once its pause is read too: a paused Bot never reads "Proactive" first.
  expect(await within(pointer).findByText(/^Proactive\./)).toBeTruthy();
  // The check itself is not a routine any more.
  expect(view.queryByText("Your inbox")).toBeNull();
  expectNoCheckIn();
});

test("Needs you: what proactivity found, on the board for every Bot and the Bot's own", async () => {
  serving({ checkIns: [checkIn()], items: [item] });
  // The board for every Bot: the Bots page draws a short strip in its place (decision 11).
  const view = await screen(
    <>
      <NeedsYouBoard />
      <BotNeedsYou agentId="inbox" />
    </>,
  );
  await view.findAllByText("Send Dana the Q3 numbers");
  expect(view.getAllByText("From proactivity").length).toBeGreaterThan(0);
  expect(view.getAllByRole("button", { name: "Work on it" }).length).toBe(2);
  expectNoCheckIn();
});

test("the offer card in a conversation: offered, Not now, and already watching", async () => {
  function Card() {
    useActiveBot("inbox");
    return (
      <CheckInOfferCard
        link="https://www.notion.so/launch-brief"
        subject="Launch brief"
        toolCallId="call_1"
      />
    );
  }
  serving();
  const offered = await screen(<Card />, "/channel/own-inbox");
  expect(await offered.findByRole("button", { name: "Turn on" })).toBeTruthy();
  expectNoCheckIn();
  fireEvent.click(offered.getByRole("button", { name: "Not now" }));
  await offered.findByText(/You can turn on proactivity/);
  expectNoCheckIn();
  cleanup();

  fresh();
  serving({
    checkIns: [
      checkIn({
        subject: "Launch brief",
        sourceLink: "https://www.notion.so/launch-brief",
        intervalMinutes: 1440,
      }),
    ],
  });
  window.localStorage.clear();
  const watching = await screen(<Card />, "/channel/own-inbox");
  await watching.findByText(/checks Launch brief once a day/);
  expectNoCheckIn();
});

test("the old address of a proactive check's page still opens it", () => {
  // The app's own route tree, as it ships; nothing is loaded, so the context is never read.
  const router = createRouter({ routeTree, context: {} as never });
  expect(
    Object.keys(router.routesByPath).includes("/routines/check-ins/$checkInId"),
  ).toBe(true);
});
