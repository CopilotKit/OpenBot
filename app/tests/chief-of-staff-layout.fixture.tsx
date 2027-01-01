import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { CHIEF_OF_STAFF_DEFAULT } from "@openbot/shared/chief-of-staff-schedule";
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
import { Toaster } from "@/components/ui/toast";
import { authKeys } from "@/lib/auth/queries";
import { NextStepCard } from "@/lib/copilot/next-step-tool";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ChatRoute } from "@/routes/_authed/_app/chief-of-staff.index";
import { Route as MadeRoute } from "@/routes/_authed/_app/chief-of-staff.made";
import { Route as ActivityRoute } from "@/routes/_authed/_app/chief-of-staff.settings.activity";
import { Route as AppsRoute } from "@/routes/_authed/_app/chief-of-staff.settings.apps";
import { Route as SettingsRoute } from "@/routes/_authed/_app/chief-of-staff.settings.index";
import { Route as InstructionsRoute } from "@/routes/_authed/_app/chief-of-staff.settings.instructions";
import { Route as ScheduleRoute } from "@/routes/_authed/_app/chief-of-staff.settings.schedule";
import { Route as TasksRoute } from "@/routes/_authed/_app/chief-of-staff.tasks";
import { PREFERENCES_PATH, preferencesResponse } from "./accounts-api";
import { answerBotAttention, answerBotsList } from "./bots-api";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  TASKS_PATH,
} from "./conversations-api";
import { answerScheduleLists, pathOf } from "./schedules-api";

/**
 * The Chief of Staff's screens and cards as pages of their own, for chief-of-staff-layout.test.tsx
 * to bundle and load in a browser, drawn through the app's own route files. `?view=`:
 *
 * - `column`: a conversation column `?width=` wide. A Needs you group with its rows (one an item a
 *   Chief of Staff raised from two Bots, one a Bot's own), the line a live look opens with, and the
 *   card `suggest_next_step` draws in each state, so the card is seen beside the row it matches.
 * - `tasks`, `tasks-empty`: the page's Tasks tab, with a question, a found item and tasks in each
 *   state, and with nothing.
 * - `tasks-never-looked-empty`: All tasks, opened by a notification's link, for a Chief of Staff
 *   that has never looked: opening it starts no look, so it says it hasn't looked yet.
 * - `made`, `made-empty`: the Made tab, with what was made and with nothing.
 * - `settings`, `settings-off`: its Settings screen, and the same while an admin has Proactivity off.
 * - `schedule`, `activity`, `instructions`, `apps`: the Settings screen's own screens.
 * - `notifications`: Notifications' row, which opens the Settings screen.
 * - `check-in-follows`: a covered Bot's proactive check, which looks on the Chief of Staff's
 *   schedule: no how often of its own, and a Change link to it.
 * - `check-in-own`: the same check while its Bot reaches the person directly: its own how often.
 * - `new-routine-follows`, `new-routine-own`: New routine's Only tell you, for Sales, which reports
 *   to the Chief of Staff (no how often, Change), and for Recruiting, which reaches the person
 *   directly (its own how often).
 * - `look-recent`, `look-running`, `look-queued`: All tasks, where Look now answers that it looked
 *   minutes ago, that it is looking already, or queues a look that `window.endLook()` ends.
 *
 * Every answer is the server's own shape, from a stand-in for the API.
 */
const params = new URLSearchParams(location.search);
const view = params.get("view") ?? "column";
const width = Number(params.get("width") ?? 420);
const filled = !view.endsWith("-empty");

/*
 * Each Bot's own proactivity, as the server has it: Sales and Finance on, Support covered with its
 * own switch off (as Ops Agent was on the test box), Recruiting on but paused after 14 days
 * unanswered. The checks and pauses below are served to match, as the server's are.
 */
const COVERAGE = [
  [
    "sales",
    "Sales",
    true,
    "2026-12-07T08:00:00Z",
    true,
    "reports",
    true,
    false,
  ],
  [
    "support",
    "Support",
    true,
    "2026-12-06T16:00:00Z",
    true,
    "reports",
    false,
    false,
  ],
  ["recruiting", "Recruiting", false, null, true, "direct", true, true],
  [
    "finance",
    "Finance",
    false,
    "2026-11-20T10:00:00Z",
    false,
    "reports",
    true,
    false,
  ],
].map(
  ([botId, name, owned, lastUsedAt, enabled, route, proactive, paused]) => ({
    botId,
    name,
    owned,
    lastUsedAt,
    enabled,
    route,
    proactive,
    paused,
  }),
);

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
  // On the default schedule, as a Chief of Staff starts.
  intervalMinutes: CHIEF_OF_STAFF_DEFAULT.intervalMinutes,
  covered: 3,
  apps: 3,
  paused: false,
  hasLooked: true,
  builtIn: true,
};

/** What the Chief of Staff closed of what Bots reported: one raised, one held back. */
const CLOSED = (
  [
    ["c1", "sales", "Acme's renewal is waiting on a signature", "raised"],
    ["c2", "support", "A ticket about login was solved by the team", "held"],
  ] as const
).map(([id, botId, title, outcome]) => ({
  item: {
    id,
    botId,
    checkInId: `chk_${botId}`,
    title,
    detail: null,
    sourceApp: null,
    sourceRef: null,
    sourceLink: null,
    status: "superseded",
    pingId: null,
    deliveredAt: null,
    resolvedAt: null,
    createdAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
  },
  outcome,
  raisedAsItemId: outcome === "raised" ? "item_9" : null,
  closedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
}));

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
    {
      originBots: [{ id: "support", name: "Support" }],
      sourceApp: "Zendesk",
      // Started in a conversation of its own, which its card's Open goes back to.
      conversationId: "conv_item_started",
    },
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

const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const BOT_REF = {
  cos: { id: "cos", name: "Chief of Staff", avatarSeed: "cos-seed" },
  sales: { id: "sales", name: "Sales", avatarSeed: "sales-seed" },
  support: { id: "support", name: "Support", avatarSeed: "support-seed" },
};

/** One look of the activity log, as `listProactivityActivity` answers it. */
const look = (over: Record<string, unknown>) => ({
  kind: "look",
  bot: BOT_REF.cos,
  chiefOfStaff: true,
  checkInId: "chk_cos",
  startedAt: ago(20),
  finishedAt: ago(19),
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
  // Paused at its limit, waiting on the person: its state reads running, with the id it is answered by.
  look({
    id: "run_paused",
    bot: BOT_REF.support,
    chiefOfStaff: false,
    checkInId: "chk_support",
    startedAt: ago(2),
    finishedAt: null,
    reads: { total: 30, apps: [{ app: "Gmail", count: 30 }] },
    outcome: {
      state: "running",
      raised: 0,
      heldBack: 0,
      skipReason: null,
      why: null,
      pausedRunId: "paused_support",
    },
  }),
  look({
    id: "run_event",
    kind: "event_check",
    bot: BOT_REF.support,
    chiefOfStaff: false,
    checkInId: null,
    startedAt: ago(8),
    finishedAt: ago(8),
    wake: {
      source: "event",
      event: {
        app: "Gmail",
        name: "A new email arrives in Gmail",
        condition: "only customer complaints",
        summary: "From Dana Reyes: Lunch on Friday?",
      },
      fromBots: [],
      inFlight: null,
    },
    outcome: {
      state: "not_woken",
      raised: 0,
      heldBack: 0,
      skipReason: null,
      why: "It wasn't a customer complaint.",
    },
    looks: 0,
  }),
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
        title: "Q4 pipeline closed above target",
        fromBot: BOT_REF.sales,
        raisedAnyway: false,
      },
      {
        itemId: "held_2",
        title: "A customer asked about invoices again",
        fromBot: BOT_REF.support,
        raisedAnyway: true,
      },
    ],
  }),
  look({
    id: "run_sales",
    bot: BOT_REF.sales,
    chiefOfStaff: false,
    checkInId: "chk_sales",
    round: { leadLookId: "run_cos", lead: false },
    reads: { total: 9, apps: [{ app: "HubSpot", count: 9 }] },
    looks: 0,
  }),
  look({
    id: "run_skipped",
    startedAt: ago(5 * 60),
    finishedAt: ago(5 * 60),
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
    checkedNotWoken: 1,
    byBot: [],
    byWake: [],
  },
  week: {
    from: ago(7 * 1440),
    to: ago(0),
    looks: 14,
    checkedNotWoken: 4,
    byBot: [
      {
        bot: BOT_REF.cos,
        chiefOfStaff: true,
        looks: 12,
        inRounds: 0,
        runNow: 1,
        skipped: 1,
        allowanceUsed: 5,
      },
      {
        bot: BOT_REF.sales,
        chiefOfStaff: false,
        looks: 0,
        inRounds: 11,
        runNow: 0,
        skipped: 0,
        allowanceUsed: 0,
      },
      {
        bot: BOT_REF.support,
        chiefOfStaff: false,
        looks: 2,
        inRounds: 0,
        runNow: 0,
        skipped: 0,
        allowanceUsed: 2,
      },
    ],
    byWake: [
      { wake: "schedule", looks: 10, checks: 30 },
      { wake: "brief", looks: 2, checks: 2 },
      { wake: "event", looks: 2, checks: 6 },
    ],
  },
};

const BRIEF = {
  enabled: true,
  time: "08:00",
  timeZone: "Europe/London",
  weekdays: [1, 2, 3, 4, 5],
  // Tomorrow at 8:00, the window's own time, as the server works it out for the person.
  nextAt: new Date(
    new Date(Date.now() + 86_400_000).setHours(8, 0, 0, 0),
  ).toISOString(),
  lastAt: ago(6 * 60),
  lastBriefId: "brief_1",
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

/** A Bot as an entry of the Tasks list names it. */
const listBot = (id: keyof typeof BOT_REF, role: "holder" | "origin") => ({
  ...BOT_REF[id],
  role,
});

/** One entry of the Tasks list, as `listTaskListEntries` answers it. */
const entry = (over: Record<string, unknown> & { id: string }) => ({
  // Everything after the kind: a card's is its conversation's id and its call's.
  sourceId: over.id.slice(over.id.indexOf(":") + 1),
  state: "needs_you",
  speed: "today",
  rank: 1,
  detail: null,
  ask: "decision",
  bots: [listBot("sales", "holder")],
  taskId: null,
  conversationId: null,
  link: null,
  sourceApp: null,
  waitingOn: null,
  looksDone: null,
  returnedAt: null,
  raisedAt: ago(40),
  updatedAt: ago(40),
  doneAt: null,
  ...over,
});

/** The Tasks list: every kind, in every state, ranked as the server ranks it, Now first. */
const ENTRIES = [
  entry({
    id: "item:item_open",
    kind: "item",
    title: "Send Acme the signed renewal",
    detail:
      "Decision: Rosa asked for the signed renewal by Friday. Sales has the draft and Support saw the same ask in a ticket.",
    speed: "now",
    rank: 1,
    sourceApp: "Gmail",
    link: "https://mail.google.com/mail/u/0/#inbox/abc",
    bots: [
      listBot("cos", "holder"),
      listBot("sales", "origin"),
      listBot("support", "origin"),
    ],
  }),
  entry({
    id: "approval:appr_1",
    kind: "approval",
    title: "Send the follow-up to dana@acme.com",
    detail: "Gmail · Send email",
    ask: "approval",
    speed: "now",
    rank: 2,
    sourceApp: "Gmail",
    conversationId: "c-appr",
  }),
  entry({
    id: "question:q1",
    kind: "question",
    title: "Which quarter should the renewal forecast cover?",
    ask: "question",
    rank: 3,
    conversationId: "c-q1",
  }),
  // A run outside any task stopped on an approval card in its conversation.
  entry({
    id: "card:c-launch:call_launch",
    kind: "card",
    title: "Post the launch note to #general",
    ask: "approval",
    speed: "now",
    rank: 3,
    conversationId: "c-launch",
  }),
  // A routine nobody is watching paused at its limit, outside any task.
  entry({
    id: "card:c-scan:call_scan",
    kind: "card",
    title: "Keep going with the competitor pricing scan?",
    detail:
      "It stopped at its step limit after reading 14 pricing pages, and was still finding new ones.",
    ask: "question",
    speed: "now",
    rank: 3,
    conversationId: "c-scan",
    bots: [listBot("support", "holder")],
  }),
  entry({
    id: "task:ready",
    kind: "task",
    title: "Draft the Q4 renewal forecast",
    detail: "The draft is in the conversation, ready to send.",
    ask: "review",
    rank: 4,
    taskId: "ready",
    conversationId: "c-ready",
    looksDone: {
      botId: "sales",
      note: "The forecast is drafted.",
      at: ago(10),
    },
  }),
  entry({
    id: "item:item_support",
    kind: "item",
    title: "Three customers are waiting on a refund",
    detail: "Action: Zendesk has three refund tickets over two days old.",
    ask: "action",
    rank: 5,
    sourceApp: "Zendesk",
    bots: [listBot("support", "holder")],
  }),
  entry({
    id: "task:working",
    kind: "task",
    title: "Sort the support queue by urgency",
    state: "being_handled",
    ask: "working",
    rank: 6,
    waitingOn: "app",
    conversationId: "c-working",
    bots: [listBot("support", "holder")],
  }),
  entry({
    id: "task:done",
    kind: "task",
    title: "Book the offsite venue",
    state: "done",
    ask: "working",
    rank: 7,
    conversationId: "c-done",
    doneAt: ago(90),
  }),
];

/** A run nobody was watching, paused at its limit (`pausedRun`): its card's heading is the entry's title. */
const paused = (
  id: string,
  rank: number,
  run: {
    verdict: "progressing" | "found" | "looping";
    reason?: "step_limit" | "cost_limit";
    host: { kind: string; title: string | null };
    summary: string;
    found?: string;
    repeated?: string;
  },
  over: Record<string, unknown> = {},
) =>
  entry({
    id: `card:thread_${id}:call_${id}`,
    kind: "card",
    title:
      run.verdict === "found"
        ? "Here's what I found"
        : run.verdict === "looping"
          ? "Something's wrong"
          : "Keep going?",
    // The server's one line under the heading: what it found or kept doing, as plain words.
    detail: (run.found ?? run.repeated ?? run.summary)
      .replaceAll("**", "")
      .replace(/^- /gm, "")
      .replaceAll("\n", ". "),
    ask: "decision",
    speed: "now",
    rank,
    pausedRun: {
      id: id.padEnd(32, "0"),
      reason: run.reason ?? "step_limit",
      verdict: run.verdict,
      steps: 100,
      host: run.host,
      summary: run.summary,
      found: run.found ?? null,
      repeated: run.repeated ?? null,
    },
    ...over,
  });

/**
 * Runs paused at their limit, one for each state its row's card is shown in on the `tasks-paused`
 * view: the answer the fixture's server gives each is by its id (`PAUSED_ANSWERS`).
 */
const PAUSED = [
  paused("a1", 1, {
    verdict: "progressing",
    host: { kind: "check-in", title: "Renewals due this month" },
    summary: "Read 40 of the 120 renewal emails and drafted replies to 12.",
  }),
  paused(
    "b2",
    2,
    {
      verdict: "found",
      reason: "cost_limit",
      host: { kind: "routine", title: "Weekly competitor pricing scan" },
      summary: "Has this week's prices for 9 of 11 competitors.",
      found:
        "- **Northwind:** $49 a seat, up from $45\n- **Contoso:** a new free tier for 3 seats\n- Two competitors' pages didn't load",
    },
    { conversationId: "c-scan", bots: [listBot("support", "holder")] },
  ),
  paused("c3", 3, {
    verdict: "looping",
    host: { kind: "check-in", title: null },
    summary: "It kept opening the same inbox page without getting further.",
    repeated:
      "Opened page 2 of the Support inbox 30 times and got page 1 each time.",
  }),
  paused("d4", 4, {
    verdict: "progressing",
    host: { kind: "check-in", title: "Morning look across your Bots" },
    summary: "Looked across 4 of your 6 Bots.",
  }),
  paused("e5", 5, {
    verdict: "progressing",
    host: { kind: "goal", title: "Keep the Q4 forecast current" },
    summary: "Updated 3 of the 5 regions.",
  }),
  paused("f6", 6, {
    verdict: "progressing",
    host: { kind: "check-in", title: "Invoices over 30 days" },
    summary: "Read 12 of the 30 open invoices.",
  }),
  paused("a7", 7, {
    verdict: "progressing",
    host: { kind: "check-in", title: "Slack mentions" },
    summary: "Read the mentions in 5 of 8 channels.",
  }),
  paused("b8", 8, {
    verdict: "progressing",
    host: { kind: "check-in", title: "Calendar conflicts this week" },
    summary: "Checked Monday to Wednesday.",
  }),
  // The app's own approval row, beside the paused ones, as the Tasks tab draws it.
  ENTRIES[1],
];

/**
 * How the server answers each paused run's answer, by its id's first two letters: kept going or
 * stopped (202), answered already (409), gone (410), or never (in flight while the shot is taken).
 */
const PAUSED_ANSWERS: Record<string, () => Promise<Response>> = {
  a1: async () => new Promise(() => {}),
  b2: async () => new Promise(() => {}),
  c3: async () =>
    Response.json(
      {
        id: "c3".padEnd(32, "0"),
        choice: "stop",
        answeredAt: new Date().toISOString(),
        conversationId: null,
      },
      { status: 202 },
    ),
  d4: async () =>
    Response.json(
      {
        id: "d4".padEnd(32, "0"),
        choice: "keep_going",
        answeredAt: new Date().toISOString(),
        conversationId: null,
      },
      { status: 202 },
    ),
  e5: async () =>
    Response.json(
      {
        type: "https://open.bot/errors/paused-run-answered",
        title: "Already answered.",
        status: 409,
        detail: "This was already answered.",
        code: "PAUSED_RUN_ANSWERED",
        category: "conflict",
        retryable: false,
        requestId: "req_fixture",
        traceId: "trace_fixture",
        choice: "keep_going",
      },
      {
        status: 409,
        headers: { "content-type": "application/problem+json" },
      },
    ),
  f6: async () =>
    Response.json(
      {
        type: "https://open.bot/errors/paused-run-gone",
        title: "It can't carry on.",
        status: 410,
        detail: "What this run was for was deleted, so it can't carry on.",
        code: "PAUSED_RUN_GONE",
        category: "not_found",
        retryable: false,
        requestId: "req_fixture",
        traceId: "trace_fixture",
      },
      {
        status: 410,
        headers: { "content-type": "application/problem+json" },
      },
    ),
  a7: async () => new Promise(() => {}),
  b8: async () => new Promise(() => {}),
};

const countsOf = (entries: typeof ENTRIES) => ({
  needsYou: entries.filter((one) => one.state === "needs_you").length,
  beingHandled: entries.filter((one) => one.state === "being_handled").length,
  done: entries.filter((one) => one.state === "done").length,
  now: entries.filter((one) => one.state === "needs_you" && one.speed === "now")
    .length,
});

const MADE = [
  ["a1", "Monday brief", "cos", "conv_cos", "document", 20],
  ["a2", "Q4 pipeline review", "sales", "conv_sales", "slides", 3 * 60],
  [
    "a3",
    "Support backlog dashboard",
    "support",
    "conv_support",
    "dashboard",
    26 * 60,
  ],
].map(([id, title, botId, conversationId, artifactKind, minutesAgo]) => ({
  id: `artifact:${id}`,
  kind: "artifact",
  title,
  botId,
  conversationId,
  artifactId: id,
  artifactKind,
  madeAt: new Date(Date.now() - Number(minutesAgo) * 60_000).toISOString(),
}));

/**
 * `look-queued`: the look Look now queued, once the test ends it (`window.endLook`): it ran and raised
 * three things. Until then the newest run is the scheduled one from two hours ago, as on the server
 * while the queued look waits its turn. Ending it reads the Chief of Staff again, as the server's
 * `activity` hint has the app do.
 */
let queuedLookEnded: (typeof SET_UP)["lastRun"] | null = null;
(window as unknown as { endLook: () => void }).endLook = () => {
  const now = new Date().toISOString();
  queuedLookEnded = {
    ...SET_UP.lastRun,
    trigger: "run_now",
    itemsRaised: 3,
    startedAt: now,
    finishedAt: now,
  };
  void queryClient.invalidateQueries({ queryKey: ["chief-of-staff"] });
};

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = pathOf(input);
  const state = {
    // Its newest look paused at its limit, waiting on the person: it reads running with the run's id.
    chiefOfStaff:
      view === "set-up"
        ? null
        : view === "tasks-paused"
          ? {
              ...SET_UP,
              lastRun: {
                ...SET_UP.lastRun,
                outcome: "running",
                itemsRaised: 0,
                finishedAt: null,
                pausedRunId: "d4".padEnd(32, "0"),
              },
            }
          : view === "tasks-never-looked-empty"
            ? { ...SET_UP, hasLooked: false, lastRun: null }
            : queuedLookEnded
              ? { ...SET_UP, lastRun: queuedLookEnded }
              : SET_UP,
    off: view === "settings-off" ? "admin" : null,
  };
  const bots = answerBotsList(input, init, { visible: BOTS });
  if (bots) return bots;
  const attention = answerBotAttention(input, init, { bots: [] });
  if (attention) return attention;
  if (path.endsWith("/people/me/task-list")) {
    const all = view === "tasks-paused" ? PAUSED : ENTRIES;
    const listed = filled && view.startsWith("tasks") ? all : [];
    return Response.json({
      entries: listed,
      counts: countsOf(filled ? all : []),
      nextCursor: null,
      // A Bot the person lost (its share taken): its items are off the list, said in its place.
      ...(view === "tasks-lost-bot"
        ? {
            unavailable: [
              {
                botId: "pipeline",
                botName: "Pipeline Bot",
                ownerName: "Ana Ruiz",
                reason: "unshared",
                sentence:
                  "Pipeline Bot isn't shared with you any more. Ask Ana Ruiz to share it with you again.",
                items: 3,
              },
            ],
          }
        : {}),
    });
  }
  // A paused run's answer, as the server gives it for that run (`PAUSED_ANSWERS`).
  const answered = path.match(/\/paused-runs\/([0-9a-f]{2})0*\/answer$/);
  if (answered && init?.method === "POST") {
    const answer = PAUSED_ANSWERS[answered[1] ?? ""];
    if (answer) return answer();
  }
  if (path.endsWith("/people/me/proactivity/activity"))
    return Response.json({ looks: LOOKS, nextCursor: null });
  if (path.endsWith("/people/me/proactivity/usage"))
    return Response.json(USAGE);
  if (path.endsWith("/people/me/morning-brief")) return Response.json(BRIEF);
  // Look now: queued (`look-queued`), one already running (`look-running`), or one that ran minutes
  // ago (`look-recent`).
  if (path.endsWith("/check-ins/chk_cos/run") && view === "look-queued")
    return Response.json({ queued: true });
  if (path.endsWith("/check-ins/chk_cos/run"))
    return Response.json({
      queued: false,
      why:
        view === "look-running"
          ? "Already looking, started 1 minute ago."
          : "Looked 3 minutes ago. You can look again in 7 minutes.",
      look: {
        runId: "run_look",
        startedAt: new Date().toISOString(),
        conversationId: "ch_1",
        running: view === "look-running",
      },
    });
  if (path.endsWith("/check-ins/chk_cos/event-wake-ups"))
    return Response.json({ eventWakeUps: WAKE_UPS, nextCursor: null });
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
  if (path === TASKS_PATH)
    return Response.json({ tasks: [], nextCursor: null });
  if (path === CONVERSATIONS_PATH) return Response.json(conversationPage([]));
  if (path.endsWith("/chief-of-staff/made"))
    return Response.json({
      made: filled ? MADE : [],
      nextCursor: null,
    });
  if (path.endsWith("/people/me/chief-of-staff")) return Response.json(state);
  if (path.endsWith("/chief-of-staff/coverage"))
    return Response.json({ coverage: COVERAGE, nextCursor: null });
  if (path.endsWith("/chief-of-staff/apps"))
    return Response.json({ apps: APPS, nextCursor: null });
  if (path.endsWith("/chief-of-staff/closed-items"))
    return Response.json({ items: CLOSED, nextCursor: null });
  if (path.endsWith("/chief-of-staff/instructions"))
    return Response.json(INSTRUCTIONS);
  if (path.endsWith("/chief-of-staff/instructions/versions"))
    return Response.json({ versions: VERSIONS, nextCursor: null });
  const one = path.match(/\/check-in-items\/([^/]+)$/)?.[1];
  if (one) {
    const found = Object.values(ITEMS).find((each) => each.id === one);
    return Response.json({ checkInItem: found });
  }
  // A Bot's pause, as the server keeps it: Recruiting's only.
  const paused = path.match(/\/bots\/([^/]+)\/check-in-pause$/)?.[1];
  if (paused) {
    const bot = COVERAGE.find((one) => one.botId === paused);
    return Response.json({
      pause: bot?.paused
        ? {
            botId: paused,
            pausedAt: new Date(Date.now() - 86_400_000).toISOString(),
            why: "Nothing this Bot raised got an answer in 14 days, so it stopped looking.",
          }
        : null,
    });
  }
  const schedules = answerScheduleLists(input, init, {
    checkIns: view.startsWith("check-in-")
      ? [CHECK_IN]
      : view.startsWith("settings")
        ? // Each Bot's own check, on where the server says its proactivity is, as its tab reads it.
          COVERAGE.filter((bot) => bot.proactive).map((bot) => ({
            ...CHECK_IN,
            id: `chk_${bot.botId}`,
            botId: bot.botId,
            conversationId: `conv_${bot.botId}`,
          }))
        : [],
  });
  if (schedules) return schedules;
  return Response.json({});
}) as typeof fetch;

setCurrentOrganization("default");
// Signed in, as every page of the app is: the switch for all Bots is the person's own.
queryClient.setQueryData(authKeys.currentUser(), {
  id: "alice",
  email: "alice@example.com",
  name: "Alice",
  role: "user",
});

const suggested = (id: string) =>
  JSON.stringify(JSON.stringify({ suggested: id }));

/** A Needs you group, as the board draws one Bot's: its header, then its rows. */
function Group({ children }: { children: ReactNode[] }) {
  return (
    <Card className="overflow-hidden" data-slot="needs-you-group">
      <div className="flex items-center gap-2.5 border-border border-b bg-muted px-3.5 py-2.5">
        <AbstractAvatar
          finish={null}
          name="Chief of Staff"
          seed="cos-seed"
          size={22}
        />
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

/** A screen of the app at its own address, drawn by the route file the app draws it with. */
const screen = (path: string, component: unknown) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    component: component as never,
  });

const rootRoute = createRootRoute({ component: Outlet });
const routes = [
  screen("/channel/$channelId", Column),
  screen("/chief-of-staff/tasks", TasksRoute.options.component),
  // Chat, where a look already running is opened; for one with none, its own page offering Set up.
  screen(
    "/chief-of-staff",
    view === "set-up"
      ? ChatRoute.options.component
      : () => <p data-slot="cos-chat">Chat</p>,
  ),
  screen("/chief-of-staff/made", MadeRoute.options.component),
  screen("/chief-of-staff/settings", SettingsRoute.options.component),
  screen("/chief-of-staff/settings/schedule", ScheduleRoute.options.component),
  screen("/chief-of-staff/settings/activity", ActivityRoute.options.component),
  screen("/chief-of-staff/settings/apps", AppsRoute.options.component),
  screen(
    "/chief-of-staff/settings/instructions",
    InstructionsRoute.options.component,
  ),
  screen("/settings/notifications", Notifications),
  screen("/routines/check-ins/$checkInId", () => (
    <CheckInRoutePage checkInId={CHECK_IN.id} />
  )),
  // Only tell you, for Sales (reports to the Chief of Staff) or Recruiting (reaches you directly).
  screen("/routines/new", () => (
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
  )),
];

/** Each view's address. */
const START: Record<string, string> = {
  column: "/channel/ch_1",
  "set-up": "/chief-of-staff",
  tasks: "/chief-of-staff/tasks",
  "tasks-empty": "/chief-of-staff/tasks",
  "tasks-never-looked-empty": "/chief-of-staff/tasks?entry=item_1",
  "tasks-paused": "/chief-of-staff/tasks",
  "tasks-lost-bot": "/chief-of-staff/tasks",
  "look-recent": "/chief-of-staff/tasks",
  "look-running": "/chief-of-staff/tasks",
  "look-queued": "/chief-of-staff/tasks",
  made: "/chief-of-staff/made",
  "made-empty": "/chief-of-staff/made",
  settings: "/chief-of-staff/settings",
  "settings-off": "/chief-of-staff/settings",
  schedule: "/chief-of-staff/settings/schedule",
  activity: "/chief-of-staff/settings/activity",
  instructions: "/chief-of-staff/settings/instructions",
  apps: "/chief-of-staff/settings/apps",
  notifications: "/settings/notifications",
  "check-in-follows": `/routines/check-ins/${CHECK_IN.id}`,
  "check-in-own": `/routines/check-ins/${CHECK_IN.id}`,
  "new-routine-follows": "/routines/new",
  "new-routine-own": "/routines/new",
};
const router = createRouter({
  routeTree: rootRoute.addChildren(routes),
  history: createMemoryHistory({
    initialEntries: [START[view] ?? "/chief-of-staff/tasks"],
  }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
      <Toaster />
    </QueryClientProvider>,
  );
