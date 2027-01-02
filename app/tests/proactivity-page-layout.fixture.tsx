import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AddEventScreen } from "@/components/bot-proactivity/add-event-screen";
import { ProactivityScreen } from "@/components/bot-proactivity/proactivity-screen";
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { BotPage } from "@/components/bot-profile/bot-tabs";
import { BotSettingsRoutePage } from "@/components/bot-profile/page";
import { LearnedNote } from "@/components/suggestions/proactivity-page";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { pluginKeys } from "@/lib/plugins/queries";
import { queryClient } from "@/query-client";

/**
 * A Bot's Proactivity tab and the screens it opens, as pages of their own for
 * proactivity-page-layout.test.tsx to bundle and load in a real browser, with the server's answers
 * held here in the API's own shapes. `?view=`:
 *
 * - `tab`: the Inbox Bot, proactive and paused: the notice with Turn back on, Reports to its Chief of
 *   Staff, two focuses and its apps, its schedule and a Gmail event that wakes it, two things it
 *   raised (one already said to be useful) and one its Chief of Staff held back, what it has learned
 *   and its recent looks.
 * - `off`: the same Bot with no proactive check: the switch off and what turning it on does.
 * - `learned`: What it has learned, on its own screen.
 * - `add-event`: Add event, for the test to pick Gmail, write a condition and press Test.
 * - `settings`: the Bot's Settings tab, its rows without Proactivity, which is a tab of its own.
 * - `findings`: the tab in the new design, with the Bot's Findings list: For review, Opened and
 *   Dismissed, and Show more for the next page.
 */
const view = new URLSearchParams(location.search).get("view") ?? "tab";
const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const ORG = "/api/v2/organizations/default";
const BOT = "inbox";

const check = (id: string, subject: string, focus: string) => ({
  id,
  botId: BOT,
  conversationId: "own-inbox",
  focus,
  subject,
  sourceLink: null,
  enabled: true,
  intervalMinutes: 60,
  followsChiefOfStaff: false,
  nextRunAt: new Date(now + 40 * 60_000).toISOString(),
  lastRunAt: ago(20),
  lastStatus: "idle",
  lastError: null,
  createdAt: ago(10_000),
  updatedAt: ago(10_000),
  lastRun: {
    outcome: "raised",
    trigger: "schedule",
    skipReason: null,
    why: null,
    itemsRaised: 1,
    startedAt: ago(20),
    finishedAt: ago(19),
  },
});

const CHECKS =
  view === "off"
    ? []
    : [
        check(
          "c1",
          "Your inbox",
          "Anything a customer is waiting on, and invoices over $1,000",
        ),
        check("c2", "Q1 launch brief", "Changes to the launch date or scope"),
      ];

const item = (id: string, title: string, detail: string, useful = false) => ({
  id,
  botId: BOT,
  checkInId: "c1",
  status: "open",
  deliveredAt: ago(30),
  resolvedAt: null,
  title,
  detail,
  sourceApp: "Gmail",
  sourceRef: null,
  sourceLink: "https://mail.google.com/mail/u/0/#inbox/1",
  pingId: null,
  createdAt: ago(30),
  feedback: useful
    ? { verdict: "useful", reasons: [], ownWords: null, at: ago(10) }
    : null,
});

const wakeUp = {
  id: "w1",
  checkInId: "c1",
  botId: BOT,
  source: "app",
  app: "gmail",
  eventType: "GMAIL_NEW_GMAIL_MESSAGE",
  eventName: "A new email arrives in Gmail",
  condition: "It's from a customer and they sound upset",
  enabled: true,
  delivery: "realtime",
  address: null,
  waitingForSecret: false,
  settings: {},
  lastEventAt: ago(45),
  lastWokeAt: ago(45),
  createdAt: ago(5_000),
  updatedAt: ago(5_000),
};

const bot = { id: BOT, name: "Inbox Bot", avatarSeed: "inbox" };
const look = (
  id: string,
  minutes: number,
  wake: Record<string, unknown>,
  outcome: Record<string, unknown>,
  apps: { app: string; count: number }[],
) => ({
  id,
  kind:
    wake.source === "event" && outcome.state === "not_woken"
      ? "event_check"
      : "look",
  bot,
  chiefOfStaff: false,
  checkInId: "c1",
  startedAt: ago(minutes),
  finishedAt: ago(minutes - 1),
  wake,
  round: null,
  reads: { total: apps.reduce((sum, one) => sum + one.count, 0), apps },
  outcome: {
    raised: 0,
    heldBack: 0,
    skipReason: null,
    why: null,
    ...outcome,
  },
  looks: outcome.state === "not_woken" ? 0 : 1,
  heldBack: [],
});

const LOOKS = [
  look("l1", 20, { source: "schedule" }, { state: "raised", raised: 1 }, [
    { app: "Gmail", count: 6 },
    { app: "Google Drive", count: 2 },
  ]),
  look(
    "l2",
    45,
    {
      source: "event",
      event: {
        app: "Gmail",
        name: "A new email arrives in Gmail",
        condition: "It's from a customer and they sound upset",
        summary: "From Dana Reyes: My order arrived broken",
      },
    },
    { state: "raised", raised: 1 },
    [{ app: "Gmail", count: 3 }],
  ),
  look(
    "l3",
    70,
    {
      source: "event",
      event: {
        // As a server before the one naming rule sent it: the identifier, put in words here.
        app: "Gmail",
        name: "GMAIL_NEW_GMAIL_MESSAGE",
        condition: "It's from a customer and they sound upset",
        summary: "From Weekly Digest: This week in design",
      },
    },
    {
      state: "not_woken",
      why: "A newsletter, not a customer.",
    },
    [],
  ),
  look("l4", 80, { source: "schedule" }, { state: "quiet" }, [
    { app: "Gmail", count: 4 },
  ]),
];

const answers: Record<string, unknown> = {
  [`${ORG}/bots/${BOT}`]: {
    bot: {
      ...bot,
      title: "Inbox",
      roleDescription: "Keeps your inbox under control.",
      visibility: "private",
      endpoint: null,
      builtIn: true,
      hasAuth: false,
      hasCallbackToken: false,
      isolated: false,
      isolationActive: false,
      isolationOffReason: null,
      hidden: false,
      pinned: false,
      systemOwned: false,
      canManage: true,
      mine: true,
      assignedToMe: false,
      runsOnOpenBotModel: true,
      keyFromOpenBot: true,
    },
  },
  [`${ORG}/bots`]: { bots: [bot], nextCursor: null },
  [`${ORG}/check-ins`]: { checkIns: CHECKS, allowed: true, nextCursor: null },
  [`${ORG}/check-in-items`]: {
    checkInItems: [
      item(
        "i1",
        "Acme's renewal quote expires Friday",
        "Dana asked twice whether you'll sign before the price goes up on the 1st.",
      ),
      item(
        "i2",
        "The board pack moved to Thursday",
        "Sam sent the new date and asked for your section by Wednesday noon.",
        true,
      ),
    ],
    nextCursor: null,
  },
  [`${ORG}/bots/${BOT}/check-in-note`]: {
    checkInNote: {
      botId: BOT,
      content: [
        '- Worth raising: "The board pack moved to Thursday"',
        '- Not worth raising: "Lunch menu changed" (too small)',
        "Only raise invoices over $1,000.",
      ].join("\n"),
      updatedAt: ago(10),
      writtenAt: ago(10),
    },
  },
  [`${ORG}/bots/${BOT}/check-in-pause`]: {
    pause:
      view === "tab"
        ? {
            botId: BOT,
            pausedAt: ago(60),
            why: "Nothing this Bot raised got an answer in 14 days, so it stopped looking.",
          }
        : null,
  },
  [`${ORG}/people/me/chief-of-staff`]: {
    chiefOfStaff: {
      botId: "cos",
      name: "Chief of Staff",
      conversationId: "conv_cos",
      checkInId: "chk_cos",
      createdAt: ago(20_000),
      lastRun: null,
      nextSweepAt: new Date(now + 30 * 60_000).toISOString(),
      intervalMinutes: 60,
      covered: 3,
    },
    off: null,
  },
  [`${ORG}/people/me/chief-of-staff/coverage`]: {
    coverage: [
      {
        botId: BOT,
        name: "Inbox Bot",
        owned: true,
        lastUsedAt: ago(30),
        enabled: true,
        route: "reports",
        proactive: true,
      },
    ],
    nextCursor: null,
  },
  [`${ORG}/people/me/chief-of-staff/closed-items`]: {
    items: [
      {
        item: {
          ...item(
            "i4",
            "Two pull requests wait on your review as code owner",
            "Action: both are blocked until you approve them.",
          ),
          status: "superseded",
        },
        outcome: "raised",
        raisedAsItemId: "cos-i1",
        why: null,
        closedAt: ago(45),
      },
      {
        item: {
          ...item(
            "i3",
            "A newsletter changed its sending day",
            "For information: Weekly Digest now arrives on Mondays.",
          ),
          status: "dismissed",
        },
        outcome: "held",
        raisedAsItemId: null,
        closedAt: ago(90),
      },
    ],
    nextCursor: null,
  },
  [`${ORG}/check-ins/c1/event-wake-ups`]: {
    eventWakeUps: [wakeUp],
    nextCursor: null,
  },
  [`${ORG}/check-ins/c2/event-wake-ups`]: {
    eventWakeUps: [],
    nextCursor: null,
  },
  [`${ORG}/event-wake-up-sources`]: {
    sources: [
      {
        source: "app",
        app: "gmail",
        name: "Gmail",
        available: true,
        unavailableReason: null,
        delivery: "realtime",
        events: [
          {
            eventType: "GMAIL_NEW_GMAIL_MESSAGE",
            // Composio's own name, as a server before the one naming rule passed it on.
            eventName: "New Gmail Message Received Trigger",
            description: "Each new email in the inbox.",
          },
        ],
      },
      {
        source: "app",
        app: "googledrive",
        name: "Google Drive",
        available: true,
        unavailableReason: null,
        delivery: "polled",
        events: [
          {
            eventType: "GOOGLEDRIVE_FILE_UPDATED_TRIGGER",
            eventName: "File Updated",
            description: "",
          },
        ],
      },
    ],
    limits: { eventsPerHour: 30, eventsPerDay: 720 },
  },
  [`${ORG}/people/me/proactivity/activity`]: {
    looks: LOOKS,
    nextCursor: null,
  },
  // The Bot's Findings list (the new design's, `findings`): each with where it stands.
  [`${ORG}/bots/${BOT}/check-in-items`]: {
    checkInItems: [
      {
        ...item(
          "i1",
          "Acme's renewal quote expires Friday",
          "Dana asked twice whether you'll sign before the price goes up on the 1st.",
        ),
        openedAt: null,
        excerpt: null,
      },
      {
        ...item(
          "i2",
          "The board pack moved to Thursday",
          "Sam sent the new date and asked for your section by Wednesday noon.",
        ),
        sourceApp: "Google Drive",
        openedAt: ago(15),
        excerpt: null,
      },
      {
        ...item(
          "i3",
          "A newsletter changed its sending day",
          "For information: Weekly Digest now arrives on Mondays.",
        ),
        status: "dismissed",
        openedAt: null,
        excerpt: null,
      },
    ],
    nextCursor: "next-page",
  },
  [`${ORG}/people/me/preferences`]: { proactive: "on", skin: "openbot" },
  [`${ORG}/routines`]: { routines: [], nextCursor: null },
  [`${ORG}/goals`]: { goals: [], nextCursor: null },
};

/** The server's check of the person's words against their latest emails, read from Gmail because none has reached OpenBot yet. */
const TESTED = {
  events: [
    {
      summary: "From Dana Reyes: My order arrived broken",
      receivedAt: ago(45),
      wouldWake: true,
      origin: "read",
      reason: "A customer, and they're upset about a broken order.",
    },
    {
      summary: "From Weekly Digest: This week in design",
      receivedAt: ago(70),
      wouldWake: false,
      origin: "read",
      reason: "A newsletter, not a customer.",
    },
    {
      summary: "From Sam Ortiz: Still no refund after two weeks",
      receivedAt: ago(200),
      wouldWake: true,
      origin: "read",
      reason: "A customer chasing a refund.",
    },
  ],
  note: null,
  readFrom: "Gmail",
};

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  ).pathname;
  if (path.endsWith("/event-wake-up-test") && init?.method === "POST")
    return Response.json(TESTED);
  const body = answers[path];
  return body === undefined
    ? Response.json({ detail: "Not here." }, { status: 404 })
    : Response.json(body);
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });
// The organization the signed-in gate would have read before the page drew.
setCurrentOrganization("default");
queryClient.setQueryData(deploymentKeys.capabilities(), {
  dataChanged: [],
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  eventWakeUps: true,
});
// `findings`: the new design, where the tab lists the Bot's Findings.
if (view === "findings")
  queryClient.setQueryData(deploymentKeys.redesign("default"), true);
/*
 * The apps it reads with, as its grants answer them: by the keys a real deployment gives them. Gmail
 * and Google Drive brokered by Composio, and OpenBot's own settings tools, which every Bot holds.
 * Invented keys ("gmail", "google-drive") read well in words by luck, and hid that the tab put the
 * real ones in words as "Composio Gmail" and "Openbot Settings".
 */
queryClient.setQueryData(pluginKeys.forAgent(BOT), {
  tools: [
    { ref: "composio-gmail/GMAIL_FETCH_EMAILS", description: "", read: true },
    {
      ref: "composio-googledrive/GOOGLEDRIVE_FIND_FILE",
      description: "",
      read: true,
    },
    {
      ref: "composio-googlecalendar/GOOGLECALENDAR_LIST_EVENTS",
      description: "",
      read: true,
    },
    { ref: "openbot-settings/how_do_i", description: "", read: true },
  ],
  skills: [],
});

function Page({ children }: { children: ReactNode }) {
  return (
    <div className="bg-background" data-page="ready">
      {children}
    </div>
  );
}

const rootRoute = createRootRoute({ component: Outlet });
const page = (path: string, component: () => ReactNode) =>
  createRoute({ getParentRoute: () => rootRoute, path, component });
const routes = [
  page("/bots/$agentId/proactivity", () => (
    <Page>
      <BotPage agentId={BOT} tab="proactivity">
        {(agent) => <ProactivityTab agent={agent} />}
      </BotPage>
    </Page>
  )),
  page("/bots/$agentId/proactivity/learned", () => (
    <Page>
      <ProactivityScreen
        agentId={BOT}
        description="It reads this every time it looks. Change anything that's wrong, one point a line."
        title="What it has learned"
      >
        {(agent) => <LearnedNote agentId={agent.id} titled={false} />}
      </ProactivityScreen>
    </Page>
  )),
  page("/bots/$agentId/settings", () => (
    <Page>
      <BotSettingsRoutePage agentId={BOT} />
    </Page>
  )),
  page("/bots/$agentId/proactivity/events/new", () => (
    <Page>
      <ProactivityScreen
        agentId={BOT}
        description="Choose something that happens in an app to wake this Bot between its looks."
        title="Add event"
      >
        {(agent) => <AddEventScreen agent={agent} />}
      </ProactivityScreen>
    </Page>
  )),
];
const start =
  view === "learned"
    ? `/bots/${BOT}/proactivity/learned`
    : view === "add-event"
      ? `/bots/${BOT}/proactivity/events/new`
      : view === "settings"
        ? `/bots/${BOT}/settings`
        : `/bots/${BOT}/proactivity`;
const router = createRouter({
  routeTree: rootRoute.addChildren(routes),
  history: createMemoryHistory({ initialEntries: [start] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
