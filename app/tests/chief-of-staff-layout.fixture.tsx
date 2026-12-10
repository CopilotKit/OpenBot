import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { TURN_ORIGIN_ACTIVITY } from "@openbot/shared/turn-origin";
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
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { ChiefOfStaffSection } from "@/components/chief-of-staff/settings-row";
import { PageShell } from "@/components/layout/page-shell";
import { NewRoutinePage } from "@/components/routines/new-routine-page";
import { CheckInRoutePage } from "@/components/suggestions/check-in-page";
import { SuggestionRow } from "@/components/suggestions/suggestion-row";
import { Card } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { NextStepCard } from "@/lib/copilot/next-step-tool";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ChiefOfStaffRoute } from "@/routes/_authed/settings/chief-of-staff";
import { Route as InstructionsRoute } from "@/routes/_authed/settings/chief-of-staff_.instructions";

/**
 * The Chief of Staff's screens and cards as pages of their own, for chief-of-staff-layout.test.tsx
 * to bundle and load in a browser. `?view=`:
 *
 * - `column`: a conversation column `?width=` wide. A Needs you group with its rows (one an item a
 *   Chief of Staff raised from two Bots, one a Bot's own), the line a live look opens with, and the
 *   card `suggest_next_step` draws in each state, so the card is seen beside the row it matches.
 * - `setup`, `page`, `instructions`, `notifications`: the Settings screens, setup and the page with
 *   their Schedule section.
 * - `setup-off`: setup while an admin has Proactivity off.
 * - `notifications-set-up`: the Notifications row once it is set up, saying how often it looks.
 * - `check-in-follows`: a covered Bot's proactive check, which looks on the Chief of Staff's
 *   schedule: no how often of its own, and a Change link to it.
 * - `check-in-own`: the same check while its Bot reaches the person directly: its own how often.
 * - `new-routine-follows`, `new-routine-own`: New routine's Only tell you, for Sales, which reports
 *   to the Chief of Staff (no how often, Change), and for Recruiting, which reaches the person
 *   directly (its own how often).
 *
 * Every answer is the server's own shape, from a stand-in for the API.
 */
const params = new URLSearchParams(location.search);
const view = params.get("view") ?? "column";
const width = Number(params.get("width") ?? 420);

const COVERAGE = [
  ["sales", "Sales", true, "2026-12-07T08:00:00Z", true, "reports", true],
  ["support", "Support", true, "2026-12-06T16:00:00Z", true, "reports", false],
  ["recruiting", "Recruiting", false, null, true, "direct", false],
  ["finance", "Finance", false, "2026-11-20T10:00:00Z", false, "reports", true],
].map(([botId, name, owned, lastUsedAt, enabled, route, proactive]) => ({
  botId,
  name,
  owned,
  lastUsedAt,
  enabled,
  route,
  proactive,
}));

const SET_UP = {
  botId: "cos",
  name: "Chief of Staff",
  conversationId: "conv_cos",
  checkInId: "chk_cos",
  createdAt: "2026-12-07T09:00:00Z",
  lastRun: {
    outcome: "raised",
    trigger: "schedule",
    skipReason: null,
    why: null,
    itemsRaised: 3,
    startedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    finishedAt: new Date(Date.now() - 2 * 3_600_000 + 60_000).toISOString(),
  },
  // Its next look: the top of the next hour, in the browser's time zone.
  nextSweepAt: new Date(new Date().setMinutes(60, 0, 0)).toISOString(),
  intervalMinutes: 60,
  covered: 3,
  apps: 3,
  paused: false,
  hasLooked: true,
  builtIn: true,
};

/** The apps the person connected: one it doesn't read, one whose connection was cut off. */
const APPS = [
  { appId: "gmail", name: "Gmail", enabled: true, needsReconnect: false },
  {
    appId: "googledrive",
    name: "Google Drive",
    enabled: true,
    needsReconnect: false,
  },
  { appId: "notion", name: "Notion", enabled: false, needsReconnect: false },
  { appId: "slack", name: "Slack", enabled: true, needsReconnect: true },
];

/**
 * Sales's proactive check: on `check-in-follows` Sales reports to the Chief of Staff and looks on its
 * schedule; on `check-in-own` it reaches the person directly and keeps its own.
 */
const CHECK_IN = {
  id: "chk_sales",
  botId: "sales",
  conversationId: "conv_sales",
  focus: "Renewals and anything a customer is waiting on",
  subject: "Renewals",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 240,
  followsChiefOfStaff: view === "check-in-follows",
  nextRunAt: new Date(Date.now() + 45 * 60_000).toISOString(),
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-01T10:00:00Z",
  lastRun: {
    outcome: "quiet",
    trigger: "schedule",
    skipReason: null,
    why: null,
    itemsRaised: 0,
    startedAt: new Date(Date.now() - 15 * 60_000).toISOString(),
    finishedAt: new Date(Date.now() - 14 * 60_000).toISOString(),
  },
};

const ORIGIN = [
  { id: "sales", name: "Sales" },
  { id: "support", name: "Support" },
];

function item(
  id: string,
  title: string,
  detail: string,
  status: string,
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    botId: "cos",
    checkInId: "chk_cos",
    title,
    detail,
    sourceApp: "Gmail",
    sourceRef: null,
    sourceLink: "https://mail.google.com/mail/u/0/#inbox/abc",
    status,
    pingId: null,
    deliveredAt: null,
    resolvedAt: null,
    createdAt: "2026-12-07T09:00:00Z",
    originBots: ORIGIN,
    ...extra,
  };
}

const ITEMS = {
  open: item(
    "item_open",
    "Send Acme the signed renewal",
    "Decision: Rosa asked for the signed renewal by Friday. Sales has the draft and Support saw the same ask in a ticket.",
    "open",
  ),
  started: item(
    "item_started",
    "Reply to the three tickets about the login outage",
    "Action: Three customers wrote in after this morning's outage. Each wants to know it's fixed.",
    "started",
    { originBots: [{ id: "support", name: "Support" }], sourceApp: "Zendesk" },
  ),
  dismissed: item(
    "item_hidden",
    "Q4 pipeline closed above target",
    "For information: Sales closed the quarter 12% above target.",
    "dismissed",
    { sourceLink: null, sourceApp: null },
  ),
  superseded: item(
    "item_cleared",
    "Approve the contractor invoice",
    "Decision: Finance flagged an invoice over the usual amount.",
    "superseded",
    { originBots: [{ id: "finance", name: "Finance" }], sourceApp: "Xero" },
  ),
};

const CLOSED = [
  {
    item: ITEMS.open,
    outcome: "raised",
    raisedAsItemId: "item_open",
    closedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  },
  {
    item: { ...ITEMS.dismissed, botId: "sales" },
    outcome: "held",
    raisedAsItemId: null,
    closedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  },
  {
    item: {
      ...ITEMS.started,
      botId: "support",
      title: "A customer asked about invoices again",
    },
    outcome: "held",
    raisedAsItemId: null,
    closedAt: new Date(Date.now() - 26 * 3_600_000).toISOString(),
  },
];

const INSTRUCTIONS = {
  text: "Each time you look, ask every Bot you cover what it found.\n\nRaise only what needs the person today. Start every detail with Decision, Action, or For information.\n\nHold back anything a Bot can finish without them.",
  version: 3,
  source: "edited",
  isDefault: false,
  createdAt: new Date(Date.now() - 3_600_000).toISOString(),
};

const VERSIONS = [
  INSTRUCTIONS,
  {
    text: "Each time you look, ask every Bot you cover what it found. Raise only what needs the person.",
    version: 2,
    source: "reset",
    createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  },
  {
    text: "Each time you look, ask every Bot you cover what it found. Raise only what needs the person.",
    version: 1,
    source: "default",
    createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
  },
];

const BOTS = [
  ...COVERAGE.map((bot) => ({
    id: bot.botId,
    name: bot.name,
    avatarSeed: `${bot.botId}-seed`,
    mine: bot.owned,
    systemOwned: false,
  })),
  {
    id: "cos",
    name: "Chief of Staff",
    avatarSeed: "cos-seed",
    mine: true,
    systemOwned: false,
  },
];

window.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(
    String(input instanceof Request ? input.url : input),
    location.origin,
  );
  const path = url.pathname;
  const state =
    view === "setup" || view === "setup-off" || view === "notifications"
      ? { chiefOfStaff: null, off: view === "setup-off" ? "admin" : null }
      : { chiefOfStaff: SET_UP, off: null };
  if (path.endsWith("/people/me/chief-of-staff")) return Response.json(state);
  if (path.endsWith("/chief-of-staff/coverage"))
    return Response.json({ coverage: COVERAGE, nextCursor: null });
  if (path.endsWith("/chief-of-staff/apps"))
    return Response.json({ apps: APPS, nextCursor: null });
  if (path.endsWith("/chief-of-staff/instructions"))
    return Response.json(INSTRUCTIONS);
  if (path.endsWith("/chief-of-staff/instructions/versions"))
    return Response.json({ versions: VERSIONS, nextCursor: null });
  if (path.endsWith("/chief-of-staff/closed-items"))
    return Response.json({ items: CLOSED, nextCursor: null });
  const one = path.match(/\/check-in-items\/([^/]+)$/)?.[1];
  if (one) {
    const found = Object.values(ITEMS).find((each) => each.id === one);
    return Response.json({ checkInItem: found });
  }
  if (path.endsWith("/bots"))
    return Response.json({ bots: BOTS, nextCursor: null });
  if (path.endsWith("/conversations"))
    return Response.json({ conversations: [], nextCursor: null });
  if (path.endsWith("/check-ins"))
    return Response.json({
      checkIns: view.startsWith("check-in-") ? [CHECK_IN] : [],
      allowed: true,
      nextCursor: null,
    });
  return Response.json({});
}) as typeof fetch;

setCurrentOrganization("default");

const suggested = (id: string) =>
  JSON.stringify(JSON.stringify({ suggested: id }));

/** A Needs you group, as the board draws one Bot's: its header, then its rows. */
function Group({ children }: { children: ReactNode[] }) {
  return (
    <Card className="overflow-hidden" data-slot="needs-you-group">
      <div className="flex items-center gap-2.5 border-border border-b bg-muted px-3.5 py-2.5">
        <AbstractAvatar name="Chief of Staff" seed="cos-seed" size={22} />
        <span className="font-semibold text-sm">Chief of Staff</span>
      </div>
      <div className="flex flex-col">
        {children.map((row, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list drawn once
          <div key={index}>
            {index > 0 ? <Separator /> : null}
            {row}
          </div>
        ))}
      </div>
    </Card>
  );
}

function Column() {
  return (
    <div
      className="flex flex-col gap-4 bg-background p-4"
      data-slot="cos-column"
      style={{ width }}
    >
      <Group>
        {[
          <SuggestionRow
            botName="Chief of Staff"
            inGroup
            key="from"
            suggestion={ITEMS.open as never}
          />,
          <SuggestionRow
            botName="Chief of Staff"
            inGroup
            key="own"
            suggestion={{ ...ITEMS.open, originBots: undefined } as never}
          />,
        ]}
      </Group>
      {/*
       * The first look writes nothing in the person's name: the Bot's own message, then its cards.
       * Work on it opens a turn with the item as the app's own chip, then the Bot picking it up.
       */}
      <div data-slot="cos-transcript">
        <CopilotKitProvider runtimeUrl={`${location.origin}/api/copilotkit`}>
          <ChatTranscript
            messages={
              [
                {
                  id: "reply",
                  role: "assistant",
                  content:
                    "I looked across Sales, Support and Finance. Here are 2 things I can take care of.",
                },
                {
                  id: "turn-origin:work",
                  role: "activity",
                  activityType: TURN_ORIGIN_ACTIVITY,
                  content: {
                    kind: "item",
                    itemId: ITEMS.open.id,
                    title: ITEMS.open.title,
                  },
                },
                {
                  id: "picked-up",
                  role: "assistant",
                  content: `I'm picking up "${ITEMS.open.title}" now.`,
                },
              ] as Message[]
            }
          />
        </CopilotKitProvider>
      </div>
      {(Object.keys(ITEMS) as (keyof typeof ITEMS)[]).map((key) => (
        <NextStepCard
          detail={ITEMS[key].detail}
          key={key}
          result={suggested(ITEMS[key].id)}
          running={false}
          sourceLink={ITEMS[key].sourceLink ?? undefined}
          title={ITEMS[key].title}
          toolCallId={`call_${key}`}
        />
      ))}
    </div>
  );
}

function Notifications() {
  return (
    <PageShell
      description="Choose where you receive updates when you’re away."
      title="Notifications"
    >
      <ChiefOfStaffSection />
    </PageShell>
  );
}

const rootRoute = createRootRoute({ component: Outlet });
const routes = [
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/channel/$channelId",
    component: Column,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/chief-of-staff",
    component: ChiefOfStaffRoute.options.component,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/chief-of-staff/instructions",
    component: InstructionsRoute.options.component,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/notifications",
    component: Notifications,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/routines/check-ins/$checkInId",
    component: () => <CheckInRoutePage checkInId={CHECK_IN.id} />,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/routines/new",
    // Only tell you, for Sales (reports to the Chief of Staff) or Recruiting (reaches you directly).
    component: () => (
      <NewRoutinePage
        agentId={view === "new-routine-follows" ? "sales" : "recruiting"}
        draft={{
          instruction: "Tell me when a renewal is waiting on me",
          title: "Renewals",
          does: "tell",
          starts: "unsaid",
          cron: null,
          timezone: "UTC",
          doneWhen: "",
          conversationId: null,
          intervalMinutes: null,
        }}
      />
    ),
  }),
];
const start =
  view === "column"
    ? "/channel/ch_1"
    : view.startsWith("new-routine-")
      ? "/routines/new"
      : view === "instructions"
        ? "/settings/chief-of-staff/instructions"
        : view.startsWith("notifications")
          ? "/settings/notifications"
          : view.startsWith("check-in-")
            ? `/routines/check-ins/${CHECK_IN.id}`
            : "/settings/chief-of-staff";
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
