import { CHIEF_OF_STAFF_DEFAULT } from "@openbot/shared/chief-of-staff-schedule";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ChecksAcrossBotsSlot } from "@/components/checks-across-bots/notifications-rows";
import { ChiefOfStaffSection } from "@/components/chief-of-staff/settings-row";
import { PageShell } from "@/components/layout/page-shell";
import { Toaster } from "@/components/ui/toast";
import { authKeys } from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as Brief } from "@/routes/_authed/settings/notifications_.brief";
import { Route as Checks } from "@/routes/_authed/settings/notifications_.checks";
import { Route as Activity } from "@/routes/_authed/settings/notifications_.checks_.activity";
import { Route as Bots } from "@/routes/_authed/settings/notifications_.checks_.bots";
import { Route as Connections } from "@/routes/_authed/settings/notifications_.checks_.connections";
import { Route as Frequency } from "@/routes/_authed/settings/notifications_.checks_.frequency";
import { Route as Instructions } from "@/routes/_authed/settings/notifications_.checks_.instructions";
import { PREFERENCES_PATH, preferencesResponse } from "./accounts-api";
import { answerBotsList } from "./bots-api";
import { CHECK_INS_PATH, pathOf } from "./schedules-api";

/**
 * Checks across Bots and Morning brief, as pages of their own, for checks-across-bots-layout.test.tsx
 * to bundle and load in a browser, drawn by the app's own route files. `?view=`:
 *
 * - `notifications`: Notifications' first group with the new design on.
 * - `checks`: Checks across Bots, set up, with something held back; `checks-new`: not set up yet.
 * - `frequency`, `bots`, `connections`, `instructions`, `activity`, `brief`: its screens.
 * - `notifications-paused`, `checks-paused`, `brief-paused`: those, with the Chief of Staff paused
 *   by 14 days unanswered, so no morning brief comes.
 *
 * Every answer is the server's own shape, from a stand-in for the API.
 */
const view = new URLSearchParams(location.search).get("view") ?? "checks";
const known = view !== "checks-new";
/** `-paused`: the Chief of Staff paused itself, nothing it raised answered for 14 days. */
const chiefPaused = view.endsWith("-paused");

const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();
const COS = { id: "cos", name: "Chief of Staff", avatarSeed: "cos-seed" };
const SALES = { id: "sales", name: "Sales", avatarSeed: "sales-seed" };
const SUPPORT = { id: "support", name: "Support", avatarSeed: "support-seed" };

const COVERAGE = [
  ["sales", "Sales", true, "reports", true, false],
  ["support", "Support", true, "reports", false, false],
  [
    "recruiting",
    "Recruiting Coordinator for Europe",
    true,
    "direct",
    true,
    false,
  ],
  ["finance", "Finance", false, "reports", true, false],
  ["legal", "Legal", true, "reports", true, true],
].map(([botId, name, enabled, route, proactive, paused]) => ({
  botId,
  name,
  owned: true,
  lastUsedAt: ago(600),
  enabled,
  route,
  proactive,
  paused,
}));

const STATE = {
  botId: "cos",
  name: "Chief of Staff",
  conversationId: "conv_cos",
  checkInId: "chk_cos",
  createdAt: ago(3000),
  lastRun: {
    outcome: "raised",
    trigger: "schedule",
    skipReason: null,
    why: null,
    itemsRaised: 1,
    startedAt: ago(120),
    finishedAt: ago(119),
  },
  nextSweepAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
  intervalMinutes: CHIEF_OF_STAFF_DEFAULT.intervalMinutes,
  covered: 4,
  apps: 3,
  paused: false,
  hasLooked: true,
  builtIn: true,
};

const APPS = [
  { appId: "gmail", name: "Gmail", enabled: true, needsReconnect: false },
  {
    appId: "googlecalendar",
    name: "Google Calendar",
    enabled: true,
    needsReconnect: false,
  },
  { appId: "notion", name: "Notion", enabled: false, needsReconnect: false },
  { appId: "slack", name: "Slack", enabled: true, needsReconnect: true },
];

const look = (over: Record<string, unknown>) => ({
  kind: "look",
  bot: COS,
  chiefOfStaff: true,
  checkInId: "chk_cos",
  startedAt: ago(120),
  finishedAt: ago(119),
  wake: { source: "schedule", event: null, fromBots: [], inFlight: null },
  round: null,
  reads: { total: 0, apps: [] },
  outcome: {
    state: "quiet",
    raised: 0,
    heldBack: 0,
    skipReason: null,
    why: null,
  },
  looks: 1,
  runNow: false,
  heldBack: [],
  ...over,
});

const LOOKS = [
  look({
    id: "run_cos",
    reads: {
      total: 21,
      apps: [
        { app: "Gmail", count: 12 },
        { app: "Slack", count: 6 },
        { app: "Calendar", count: 3 },
      ],
    },
    outcome: {
      state: "raised",
      raised: 1,
      heldBack: 2,
      skipReason: null,
      why: null,
    },
    heldBack: [
      {
        itemId: "held_1",
        title:
          "Q4 pipeline closed above target, with three renewals signed early",
        fromBot: SALES,
        raisedAnyway: false,
      },
      {
        itemId: "held_2",
        title: "A customer asked about invoices again",
        fromBot: SUPPORT,
        raisedAnyway: true,
      },
    ],
  }),
  look({
    id: "run_sales",
    bot: SALES,
    chiefOfStaff: false,
    checkInId: "chk_sales",
    round: { leadLookId: "run_cos", lead: false },
    reads: { total: 9, apps: [{ app: "HubSpot", count: 9 }] },
    looks: 0,
  }),
  look({
    id: "run_skipped",
    startedAt: ago(300),
    finishedAt: ago(300),
    wake: { source: "run_now", event: null, fromBots: [], inFlight: null },
    outcome: {
      state: "skipped",
      raised: 0,
      heldBack: 0,
      skipReason: "busy",
      why: "Another look was still running.",
    },
    looks: 0,
  }),
];

const USAGE = {
  looksPerDay: 24,
  timeZone: "Europe/London",
  today: {
    from: ago(600),
    to: ago(0),
    looks: 3,
    checkedNotWoken: 0,
    byBot: [],
    byWake: [],
  },
  week: {
    from: ago(7 * 1440),
    to: ago(0),
    looks: known ? 14 : 0,
    checkedNotWoken: known ? 2 : 0,
    byBot: known
      ? [
          {
            bot: COS,
            chiefOfStaff: true,
            looks: 12,
            inRounds: 0,
            runNow: 1,
            skipped: 1,
            allowanceUsed: 5,
          },
          {
            bot: SALES,
            chiefOfStaff: false,
            looks: 0,
            inRounds: 11,
            runNow: 0,
            skipped: 0,
            allowanceUsed: 0,
          },
        ]
      : [],
    byWake: known
      ? [
          { wake: "schedule", looks: 10, checks: 30 },
          { wake: "brief", looks: 2, checks: 2 },
        ]
      : [],
  },
};

const BRIEF = {
  enabled: true,
  time: "08:00",
  timeZone: "Europe/London",
  weekdays: [1, 2, 3, 4, 5],
  nextAt: new Date(Date.now() + 86_400_000).toISOString(),
  lastAt: known ? ago(6 * 60) : null,
  lastBriefId: known ? "brief_1" : null,
};

/** The Chief of Staff's own check-in, paused, as the check-ins list carries it. */
const CHIEF_CHECK_IN = {
  id: "chk_cos",
  botId: "cos",
  conversationId: "conv_cos",
  focus: "",
  subject: "",
  sourceLink: null,
  enabled: true,
  intervalMinutes: CHIEF_OF_STAFF_DEFAULT.intervalMinutes,
  nextRunAt: ago(8 * 1440),
  lastRunAt: ago(8 * 1440),
  lastStatus: "idle",
  lastError: null,
  createdAt: ago(3000),
  updatedAt: ago(3000),
  lastRun: null,
  pause: {
    botId: "cos",
    pausedAt: ago(8 * 1440),
    why: "Nothing your Chief of Staff raised got an answer in 14 days, so it stopped checking.",
  },
};

const WAKE_UPS = [
  {
    id: "wake_1",
    checkInId: "chk_cos",
    botId: "cos",
    source: "app",
    app: "gmail",
    eventType: "GMAIL_NEW_GMAIL_MESSAGE",
    eventName: "A new email arrives in Gmail",
    condition: "it's a customer complaint",
    enabled: true,
    delivery: "realtime",
    address: null,
    waitingForSecret: false,
    settings: {},
    lastEventAt: null,
    lastWokeAt: null,
    createdAt: ago(3000),
    updatedAt: ago(3000),
  },
];

const INSTRUCTIONS = {
  text: "Each time you look, ask every Bot you cover what it found.\n\nRaise only what needs me today. Start every detail with Decision, Action, or For information.",
  version: 3,
  source: "edited",
  isDefault: false,
  createdAt: ago(60),
};

const VERSIONS = [
  INSTRUCTIONS,
  {
    text: "Each time you look, ask every Bot you cover what it found. Raise only what needs the person.",
    version: 2,
    source: "reset",
    createdAt: ago(2 * 1440),
  },
];

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = pathOf(input);
  if (path.endsWith("/deployment"))
    return Response.json({ edition: "team", api: ["v2"], redesign: true });
  const bots = answerBotsList(input, init, {
    visible: [
      ...COVERAGE.map((bot) => ({
        id: bot.botId,
        name: bot.name,
        avatarSeed: `${bot.botId}-seed`,
        mine: true,
        systemOwned: false,
      })),
      {
        id: "cos",
        name: "Chief of Staff",
        avatarSeed: "cos-seed",
        mine: true,
        systemOwned: false,
      },
    ],
  });
  if (bots) return bots;
  if (path === PREFERENCES_PATH)
    return preferencesResponse({
      preferences: {
        messageListEmphasis: "thread",
        selfHostBannerDismissed: true,
        narration: null,
        skin: "openbot",
        proactive: "on",
      },
    });
  if (path === CHECK_INS_PATH)
    return Response.json({
      checkIns: chiefPaused ? [CHIEF_CHECK_IN] : [],
      allowed: true,
      nextCursor: null,
    });
  if (path.endsWith("/people/me/proactivity/activity"))
    return Response.json({ looks: known ? LOOKS : [], nextCursor: null });
  if (path.endsWith("/people/me/proactivity/usage"))
    return Response.json(USAGE);
  if (path.endsWith("/people/me/morning-brief")) return Response.json(BRIEF);
  if (path.endsWith("/check-ins/chk_cos/event-wake-ups"))
    return Response.json({ eventWakeUps: WAKE_UPS, nextCursor: null });
  // A person with none is answered null, and nothing is made (getChiefOfStaff).
  if (path.endsWith("/people/me/chief-of-staff"))
    return Response.json({ chiefOfStaff: known ? STATE : null, off: null });
  if (path.endsWith("/chief-of-staff/coverage"))
    return Response.json({ coverage: COVERAGE, nextCursor: null });
  if (path.endsWith("/chief-of-staff/apps"))
    return Response.json({ apps: APPS, nextCursor: null });
  if (path.endsWith("/chief-of-staff/closed-items"))
    return Response.json({ items: [], nextCursor: null });
  if (path.endsWith("/chief-of-staff/instructions"))
    return Response.json(INSTRUCTIONS);
  if (path.endsWith("/chief-of-staff/instructions/versions"))
    return Response.json({ versions: VERSIONS, nextCursor: null });
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

setCurrentOrganization("default");
queryClient.setQueryData(authKeys.currentUser(), {
  id: "alice",
  email: "alice@example.com",
  name: "Alice",
  role: "user",
});

const rootRoute = createRootRoute({ component: Outlet });
const screen = (path: string, component: unknown) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    component: component as never,
  });

const routes = [
  screen("/settings/notifications", () => (
    <PageShell
      description="Choose where you receive updates when you’re away."
      title="Notifications"
    >
      <ChecksAcrossBotsSlot today={<ChiefOfStaffSection />} />
    </PageShell>
  )),
  screen("/settings/notifications/checks", Checks.options.component),
  screen(
    "/settings/notifications/checks/frequency",
    Frequency.options.component,
  ),
  screen("/settings/notifications/checks/bots", Bots.options.component),
  screen(
    "/settings/notifications/checks/connections",
    Connections.options.component,
  ),
  screen(
    "/settings/notifications/checks/instructions",
    Instructions.options.component,
  ),
  screen("/settings/notifications/checks/activity", Activity.options.component),
  screen("/settings/notifications/brief", Brief.options.component),
];

const START: Record<string, string> = {
  notifications: "/settings/notifications",
  checks: "/settings/notifications/checks",
  "checks-new": "/settings/notifications/checks",
  frequency: "/settings/notifications/checks/frequency",
  bots: "/settings/notifications/checks/bots",
  connections: "/settings/notifications/checks/connections",
  instructions: "/settings/notifications/checks/instructions",
  activity: "/settings/notifications/checks/activity",
  brief: "/settings/notifications/brief",
  "notifications-paused": "/settings/notifications",
  "checks-paused": "/settings/notifications/checks",
  "brief-paused": "/settings/notifications/brief",
};

const router = createRouter({
  routeTree: rootRoute.addChildren(routes),
  history: createMemoryHistory({
    initialEntries: [START[view] ?? "/settings/notifications/checks"],
  }),
});

/*
 * These screens are the new design's, so they are drawn in it, as the app draws them under its frame
 * (`data-redesign` on <html>, which `PageShell` reads to draw a `RedesignPage`): its flat rows and
 * its title with no line under it. Drawn without it, they came out in today's cards, and the shots
 * looked nothing like the design.
 */
document.documentElement.dataset.redesign = "";

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
      <Toaster />
    </QueryClientProvider>,
  );
