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
import {
  BotAdminBotPage,
  type BotAdminTab,
} from "@/components/bot-admin/bot-page";
import { BotAdminHome } from "@/components/bot-admin/home";
import { BotAdminFrame } from "@/components/bot-admin/layout";
import { BotAdminOverview } from "@/components/bot-admin/overview";
import { BotAdminRoutinesTab } from "@/components/bot-admin/routines-tab";
import {
  BotAdminActivityTab,
  BotAdminConnectorsTab,
  BotAdminSharingTab,
  BotAdminSkillsTab,
} from "@/components/bot-admin/tabs";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentProfile } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { modelKeys } from "@/lib/models/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";

/**
 * Bot admin's screens, as pages of their own for bot-admin-screens-layout.test.tsx to bundle and
 * load in a real browser, with the server's answers held here in the API's own shapes. `?view=`:
 *
 * - `home`: Bot admin's home in an organization of 42, as an admin: the last 30 days' figures and
 *   five Bots, one Active with five people and teams on it, one New, one Quiet, one somebody else's
 *   private Bot (listed, not openable), and one with a long name and description.
 * - `overview`: the Support desk Bot's Overview: its instructions, then Behavior, Access and More.
 * - `model`: the same, with the Model row's popover to open (the test presses it).
 * - `spend`: the same, with the Spend row's limit form to open (the test presses it).
 * - `skills`, `routines`, `connectors`, `sharing`, `activity`: its other tabs, each as its route
 *   mounts it.
 * - `home-monthly`, `activity-monthly`: those two on the monthly plan, whose footnote says more.
 *
 * `&publishing=1` makes the Support desk Bot the viewer's own, private and shared with nobody, and
 * this page's server publishes it to everyone and unpublishes it as the real one does.
 *
 * Every read a screen makes is answered here; one that isn't is listed in `window.unanswered` and
 * fails the test, so no screenshot shows a "Couldn't load" the real product wouldn't.
 */
const asked = new URLSearchParams(location.search).get("view") ?? "home";
const monthly = asked.endsWith("-monthly");
const view = asked.replace(/-monthly$/, "");
const publishing = new URLSearchParams(location.search).has("publishing");
const now = Date.now();
const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
const ORG = "/api/v2/organizations/default";
const BOT = "support";

const profile = (
  id: string,
  name: string,
  roleDescription: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  name,
  title: "",
  roleDescription,
  avatarSeed: id,
  visibility: "public",
  endpoint: null,
  builtIn: false,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: false,
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  owner: { id: "u-sam", name: "Sam Ortiz" },
  ...extra,
});

const BOTS = [
  profile(
    BOT,
    "Support desk",
    "Answers customers' questions from the help centre and opens tickets.",
    {
      instructions:
        "Answer from the help centre first. When a customer is upset or asks for a refund, open a ticket in Zendesk and tell them a person will reply within a day. Never promise a date for a fix.",
      isolated: true,
      ...(publishing
        ? {
            visibility: "private",
            mine: true,
            owner: { id: "u-dana", name: "Dana Reyes" },
          }
        : {}),
      viewerAccess: {
        role: "owner",
        canEdit: true,
        canDelete: true,
        canShare: true,
        canManageAccess: true,
        canTransferOwnership: true,
        canSeeAudit: true,
      },
      defaultModel: {
        model: "claude-sonnet-5-5",
        source: "provider",
        effort: null,
      },
    },
  ),
  profile("sales-notes", "Sales notes", "Writes up every sales call.", {
    owner: { id: "u-dana", name: "Dana Reyes" },
    mine: true,
  }),
  profile("onboarding", "Onboarding buddy", "Helps new starters find things."),
  profile("payroll", "Payroll", "", {
    visibility: "private",
    canManage: false,
    withheld: true,
  }),
  profile(
    "research",
    "Market research and competitive intelligence for the enterprise team",
    "Reads analysts' reports, competitors' pricing pages and release notes every week, and writes a two-page brief on what changed and why it matters for our deals.",
  ),
];

const person = (id: string, name: string, role = "user") => ({
  type: "user",
  id,
  name,
  image: null,
  role,
});

const SUMMARY = {
  from: ago(30),
  to: ago(0),
  days: 30,
  totals: {
    bots: 5,
    activeBots: 2,
    conversations: 1284,
    previousConversations: 1032,
    people: 31,
    members: 42,
  },
  bots: [
    {
      botId: BOT,
      conversations: 912,
      previousConversations: 700,
      people: 24,
      status: "active",
      participants: [
        person("u-sam", "Sam Ortiz", "owner"),
        {
          type: "team",
          id: "t-support",
          name: "Support",
          members: 12,
          role: "user",
        },
        person("u-ana", "Ana Lima", "bot_admin"),
        person("u-kai", "Kai Brown"),
        person("u-lee", "Lee Park"),
        person("u-mo", "Mo Rahman"),
        person("u-noa", "Noa Levi"),
      ],
    },
    {
      botId: "sales-notes",
      conversations: 0,
      previousConversations: 0,
      people: 0,
      status: "new",
      participants: [person("u-dana", "Dana Reyes", "owner")],
    },
    {
      botId: "onboarding",
      conversations: 3,
      previousConversations: 40,
      people: 2,
      status: "quiet",
      participants: [
        person("u-sam", "Sam Ortiz", "owner"),
        {
          type: "organization",
          id: "default",
          name: "Everyone at CopilotKit",
          members: 42,
          role: "user",
        },
      ],
    },
    {
      botId: "payroll",
      conversations: 12,
      previousConversations: 11,
      people: 1,
      status: "active",
      participants: [person("u-jo", "Jo Chen", "owner")],
    },
    {
      botId: "research",
      conversations: 357,
      previousConversations: 281,
      people: 9,
      status: "active",
      participants: [
        person("u-ana", "Ana Lima", "owner"),
        {
          type: "team",
          id: "t-sales",
          name: "Enterprise sales and partnerships",
          members: 18,
          role: "user",
        },
      ],
    },
  ],
};

const MODELS = {
  provider: "anthropic",
  source: "provider",
  exposure: "allowed",
  default: "claude-sonnet-5-5",
  models: [
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      vendor: "anthropic",
      efforts: ["low", "medium", "high"],
      defaultEffort: "high",
    },
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      vendor: "anthropic",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
    { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", vendor: "anthropic" },
  ],
  choosable: true,
  listed: true,
  imageModels: [],
  imageModel: null,
};

const INSTRUCTIONS =
  "Answer from the help centre first. When a customer is upset or asks for a refund, open a ticket in Zendesk and tell them a person will reply within a day. Never promise a date for a fix.";

const skill = (slug: string, title: string, summary: string) => ({
  slug,
  title,
  summary,
  ownBot: true,
  otherBots: 0,
  files: [
    { path: "SKILL.md", bytes: 412, mediaType: "text/markdown", text: true },
  ],
  editedBy: { id: "u-sam", name: "Sam Ortiz" },
  editedAt: ago(12),
});

const learnedSkill = (name: string, scope: "global" | "personal") => ({
  name,
  description: `What it learned: ${name.toLowerCase()}.`,
  scope,
  files: [{ path: "SKILL.md", binary: false }],
  source: {
    revision: "3",
    approvedAt: scope === "global" ? ago(5) : null,
    approvedBy: scope === "global" ? { id: "u-sam", name: "Sam Ortiz" } : null,
    editedAt: null,
    editedBy: null,
  },
});

const routineItem = (
  id: string,
  kind: string,
  name: string,
  state: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  kind,
  name,
  state,
  source: null,
  when: "",
  onlyIf: null,
  does: null,
  partOf: null,
  createdBy: { id: "u-sam", name: "Sam Ortiz" },
  postsIn: { conversationId: null, title: null, newEachRun: false },
  lastRun: null,
  nextRunAt: null,
  canResume: true,
  ...extra,
});

const connector = (
  appId: string,
  title: string,
  description: string,
  total: number,
  askFirst: number,
) => ({
  appId,
  title,
  logo: null,
  description,
  counts: { total, on: total - 1, askFirst },
});

const member = (id: string, name: string, role: string) => ({
  id,
  email: `${name.split(" ")[0]?.toLowerCase()}@example.com`,
  name,
  image: null,
  role,
  joinedAt: ago(200),
  removable: role !== "owner",
  assignableRoles: [],
});

const answers: Record<string, unknown> = {
  [`${ORG}/bot-admin/summary`]: SUMMARY,
  [`${ORG}/bot-folders`]: {
    folders: [],
    nextCursor: null,
    canAddToLibrary: true,
  },
  [`${ORG}/bot-places`]: { places: [], nextCursor: null },
  [`${ORG}/bots/${BOT}`]: { bot: BOTS[0] },
  [`${ORG}/bots`]: { bots: BOTS, nextCursor: null },
  [`${ORG}/bots/read`]: { bots: BOTS },
  [`${ORG}/bots/${BOT}/delegation`]: {
    botId: BOT,
    mode: "self",
    model: null,
    effort: null,
    instructions: "",
    agents: [],
    canManage: true,
  },
  [`${ORG}/model-catalogue`]: MODELS,
  [`${ORG}/routines`]: {
    routines: [
      {
        id: "r1",
        botId: BOT,
        schedule: "Every Monday at 9:00",
        cron: "0 9 * * 1",
        timezone: "UTC",
        instruction: "Sum up last week's tickets by theme.",
        title: "Weekly ticket digest",
        conversation: {
          id: "c-support",
          name: "Support desk",
          title: "Weekly ticket digest",
          gone: false,
        },
        enabled: true,
        nextRunAt: new Date(now + 3 * 86_400_000).toISOString(),
        lastRun: { status: "succeeded", at: ago(4) },
        goalId: null,
        createdAt: ago(60),
      },
    ],
    nextCursor: null,
  },
  // Each Bot admin slice's own read, as the server answers it (shapes from api/openapi.yaml).
  [`${ORG}/bots/${BOT}/determined`]: {
    botId: BOT,
    instructions: {
      path: "INSTRUCTIONS.md",
      supported: true,
      text: INSTRUCTIONS,
      edited: true,
      editedBy: { id: "u-sam", name: "Sam Ortiz" },
      editedAt: ago(9),
      maxLength: 32000,
    },
    skills: [
      skill(
        "refund-requests",
        "Refund requests",
        "Use when a customer asks for money back.",
      ),
      skill(
        "ticket-triage",
        "Ticket triage",
        "Use when a new ticket needs a queue and a priority.",
      ),
    ],
  },
  [`${ORG}/bots/${BOT}/learned`]: {
    globalReadable: true,
    global: [
      learnedSkill("Spot an outage", "global"),
      learnedSkill("Tone for upset customers", "global"),
    ],
    personal: [learnedSkill("Preferences", "personal")],
  },
  [`${ORG}/bots/${BOT}/routines-and-triggers`]: {
    items: [
      routineItem("rt-digest", "routine", "Weekly ticket digest", "on", {
        when: "Every Monday at 9:00 AM",
        does: "Sum up last week's tickets by theme.",
        lastRun: { status: "succeeded", at: ago(4), why: null },
        nextRunAt: new Date(now + 3 * 86_400_000).toISOString(),
      }),
      routineItem("rt-queue", "goal", "Keep the ticket queue under ten", "on", {
        when: "When asked, or when one of its triggers fires",
      }),
      routineItem("rt-new", "trigger", "New Zendesk ticket", "paused", {
        source: { id: "zendesk", name: "Zendesk" },
        when: "A ticket is opened in Zendesk",
        partOf: {
          kind: "goal",
          id: "rt-queue",
          name: "Keep the ticket queue under ten",
        },
      }),
    ],
    nextCursor: null,
  },
  [`${ORG}/bots/${BOT}/routine-events`]: { apps: [], note: null },
  [`${ORG}/bots/${BOT}/connectors`]: {
    connectors: [
      connector("zendesk", "Zendesk", "Tickets, users and help centre", 6, 1),
      connector("gmail", "Gmail", "Read and draft email", 5, 1),
    ],
    nextCursor: null,
  },
  [`${ORG}/bots/${BOT}/app-requests`]: {
    waiting: [],
    waitingTotal: 0,
    handled: [],
  },
  [`${ORG}/bot-admin/app-requests`]: {
    waiting: [
      {
        bot: { id: BOT, name: "Support desk" },
        appId: "salesforce",
        appTitle: "Salesforce",
        logo: null,
        kind: "enable",
        actions: [],
        status: "waiting",
        requesters: [
          {
            requestId: "req-1",
            person: {
              id: "u-kai",
              name: "Kai Brown",
              email: "kai@example.com",
            },
            note: "Escalations need the account's renewal date.",
            urgent: false,
            askedAt: ago(2),
          },
        ],
        askedAt: ago(2),
        urgent: false,
        decidedBy: null,
        decidedAt: null,
        decisionNote: null,
        requestersTold: false,
        canApprove: true,
        canDecline: true,
        approveRefusal: null,
      },
    ],
    waitingTotal: 1,
    handled: [],
  },
  [`${ORG}/bots/${BOT}/access`]: {
    botId: BOT,
    owner: {
      id: "u-sam",
      name: "Sam Ortiz",
      email: "sam@example.com",
      image: null,
    },
    grants: [
      {
        principal: {
          type: "team",
          id: "t-support",
          name: "Support",
          memberCount: 12,
        },
        role: "user",
        source: "team",
        grantedBy: "u-sam",
        grantedAt: ago(40),
      },
      {
        principal: {
          type: "user",
          id: "u-ana",
          name: "Ana Lima",
          email: "ana@example.com",
          image: null,
        },
        role: "bot_admin",
        source: "direct",
        grantedBy: "u-sam",
        grantedAt: ago(30),
      },
      {
        principal: {
          type: "user",
          id: "u-kai",
          name: "Kai Brown",
          email: "kai@example.com",
          image: null,
        },
        role: "user",
        source: "direct",
        grantedBy: "u-sam",
        grantedAt: ago(20),
      },
    ],
    openToEveryone: true,
    shareConversations: false,
    shareLearning: true,
    defaultConversationLevel: "read_reply",
    defaultLearning: { teaches: true, benefits: true },
    people: [],
  },
  [`${ORG}/bots/${BOT}/sharing`]: {
    botId: BOT,
    shareConversations: false,
    shareLearning: true,
    conversationAudience: "everyone",
    defaultConversationLevel: "read",
    defaultLearning: { teaches: true, benefits: true },
    principals: [],
  },
  [`${ORG}/bots/${BOT}/shared-conversations`]: {
    conversations: [],
    nextCursor: null,
  },
  [`${ORG}/bots/${BOT}/spend-limit`]: {
    botId: BOT,
    monthlyLimitUsd: 50,
    spentUsd: 44,
    unpricedRequests: 0,
    periodStart: ago(15),
    resetsAt: new Date(now + 16 * 86_400_000).toISOString(),
    warnAt: 0.85,
    state: "near",
    canChange: true,
    changed: { personId: "u-sam", name: "Sam Ortiz", at: ago(15) },
  },
  [`${ORG}/bots/${BOT}/audit-log`]: {
    entries: [
      {
        id: "a-1",
        kind: "change",
        eventType: "bot.access_granted",
        at: ago(1),
        actor: { type: "person", id: "u-sam", name: "Sam Ortiz" },
        runId: null,
        conversation: null,
        details: {
          principalType: "user",
          principalId: "u-kai",
          principalName: "Kai Brown",
          before: null,
          after: "user",
        },
      },
    ],
    nextCursor: null,
    total: 1,
    totalIsAtLeast: false,
    retention: { auditDays: 365, conversationDays: 90 },
  },
  [`${ORG}/bots/${BOT}/models`]: {
    botId: BOT,
    defaultModel: "anthropic/claude-sonnet-5-5",
    allowed: "some",
    models: ["anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5-5"],
    chosenHere: true,
  },
  [`${ORG}/bots/${BOT}/usage`]: {
    botId: BOT,
    days: 30,
    from: ago(29).slice(0, 10),
    to: ago(0).slice(0, 10),
    conversations: { value: 912, previous: 700 },
    people: { value: 24, previous: 20, withAccess: 26 },
    runs: { value: 1040, previous: 830, failed: 6 },
    scheduledRuns: { value: 4, previous: 4, skippedByCondition: 0 },
    spend: {
      estimatedUsd: 412.5,
      previousUsd: 350.1,
      mostlyModel: "claude-sonnet-5-5",
      unpricedRequests: 14,
    },
    perDay: Array.from({ length: 30 }, (_, index) => ({
      date: ago(29 - index).slice(0, 10),
      conversations: 20 + ((index * 7) % 15),
    })),
    mostActive: [
      { personId: "u-kai", name: "Kai Brown", conversations: 140 },
      { personId: "u-lee", name: "Lee Park", conversations: 96 },
    ],
  },
  [`${ORG}/bot-usage`]: {
    days: 30,
    from: ago(29).slice(0, 10),
    to: ago(0).slice(0, 10),
    bots: { value: 5, active: 3 },
    conversations: { value: 1284, previous: 1032 },
    people: { value: 31, previous: 27, inWorkspace: 42 },
    spend: {
      estimatedUsd: 498.75,
      previousUsd: 410.2,
      mostlyModel: "claude-sonnet-5-5",
      unpricedRequests: 26,
    },
    byBot: [
      {
        botId: BOT,
        conversations: 912,
        people: 24,
        estimatedUsd: 412.5,
        unpricedRequests: 0,
        lastActiveAt: ago(0),
      },
      {
        botId: "research",
        conversations: 357,
        people: 9,
        estimatedUsd: 86.25,
        unpricedRequests: 0,
        lastActiveAt: ago(1),
      },
      // Ran only on the organization's own model, which has no known price.
      {
        botId: "payroll",
        conversations: 12,
        people: 1,
        estimatedUsd: 0,
        unpricedRequests: 26,
        lastActiveAt: ago(2),
      },
    ],
  },
  // No plan of the organization's own: the usage footnote asks which kind it is on.
  [`${ORG}/plan`]: {
    required: false,
    status: "not_required",
    trialEndsAt: null,
    renewsAt: null,
    addCardUrl: null,
  },
  [`${ORG}/billing`]: {
    status: "paid",
    since: ago(40),
    asOf: ago(0),
    trialEndsAt: null,
    trialDaysLeft: null,
    locksAt: null,
    daysUntilLock: null,
    lockReason: null,
    canPay: true,
    billingUrl: "https://billing.example.com/openbot",
    connected: true,
    noticeDue: false,
  },
  // The person's own reads the Bot's pages make too (For you, their apps and approvals on it).
  [`${ORG}/bots/${BOT}/lifecycle`]: {
    botId: BOT,
    paused: false,
    pausedAt: null,
    notify: "all",
  },
  [`${ORG}/bots/${BOT}/grants`]: { grants: [], nextCursor: null },
  [`${ORG}/bots/${BOT}/check-in-note`]: {
    checkInNote: {
      botId: BOT,
      content: "",
      updatedAt: ago(3),
      editedAt: null,
    },
  },
  [`${ORG}/bots/${BOT}/shared-use`]: { apps: [], pending: [] },
  [`${ORG}/bots/${BOT}/apps`]: { apps: [], nextCursor: null },
  [`${ORG}/people/me/capabilities`]: {
    capabilities: {
      useBots: true,
      cloudBrowser: true,
      cloudNetwork: true,
      cloudComputer: true,
      localComputer: true,
      customRules: true,
      passwordManager: false,
      slackTeams: true,
      teamBots: true,
      ownerApps: true,
      isolatedComputers: true,
      proactive: true,
    },
    enforced: true,
  },
  [`${ORG}/bots/${BOT}/activity`]: {
    inProgress: [],
    scheduled: [],
    onDemand: [],
    completed: [],
    completedNextCursor: null,
  },
  [`${ORG}/tasks`]: { tasks: [], nextCursor: null },
  [`${ORG}/conversations`]: { conversations: [], nextCursor: null },
  [`${ORG}/people/me/approvals`]: { approvals: [], nextCursor: null },
  [`${ORG}/people/me/questions`]: { questions: [], nextCursor: null },
  [`${ORG}/people/me/bot-attention`]: {
    attention: [],
    lastPingId: null,
    nextCursor: null,
  },
  [`${ORG}/people/me/memory-sources`]: { sources: [], nextCursor: null },
  [`${ORG}/people/me/approval-preferences`]: {
    enabled: true,
    autoReview: false,
    hostCommands: "ask",
    effectiveHostCommands: "ask",
  },
  [`${ORG}/people/me/approval-rules`]: { approvalRules: [], nextCursor: null },
  [`${ORG}/people/me/destinations`]: { destinations: [], nextCursor: null },
  [`${ORG}/settings/apps`]: { lockedDown: false },
  [`${ORG}/approval-settings`]: {
    enforceAutoReview: false,
    customRulesEnabled: true,
    hostCommandsCap: "allow",
    actionKinds: {},
  },
  [`${ORG}/approval-rules`]: { approvalRules: [], nextCursor: null },
  [`${ORG}/team-bots`]: { teamBots: [], nextCursor: null },
  [`${ORG}/teams`]: {
    teams: [
      {
        id: "t-support",
        name: "Support",
        description: "Everybody who answers customers.",
        parentTeamId: null,
        source: "openbot",
        memberCount: 12,
        role: "maintainer",
        canManage: true,
        canMove: true,
        canDelete: true,
        createdAt: ago(300),
      },
    ],
    nextCursor: null,
  },
  [`${ORG}/members`]: {
    members: [
      member("u-dana", "Dana Reyes", "admin"),
      member("u-sam", "Sam Ortiz", "member"),
      member("u-ana", "Ana Lima", "member"),
      member("u-kai", "Kai Brown", "member"),
    ],
    nextCursor: null,
  },
  [`${ORG}/goals`]: { goals: [], nextCursor: null },
  [`${ORG}/check-ins`]: { checkIns: [], allowed: true, nextCursor: null },
  [`${ORG}/check-in-items`]: { checkInItems: [], nextCursor: null },
  // What the Bot found, on its Overview.
  [`${ORG}/bots/${BOT}/check-in-items`]: { checkInItems: [], nextCursor: null },
  [`${ORG}/people/me/preferences`]: { proactive: "on", skin: "openbot" },
};

/** Every address the page asked for and this fixture doesn't answer, for the test to print. */
const unanswered = new Set<string>();
(window as unknown as { unanswered: Set<string> }).unanswered = unanswered;

/** A Bot of the viewer's own, shared with nobody until it is published. */
const access = answers[`${ORG}/bots/${BOT}/access`] as Record<string, unknown>;
if (publishing)
  Object.assign(access, {
    owner: {
      id: "u-dana",
      name: "Dana Reyes",
      email: "dana@example.com",
      image: null,
    },
    grants: [],
    openToEveryone: false,
  });

/** Publishing to everyone (PUT) and unpublishing (DELETE), and what each changes in the reads. */
function publish(method: string): Response {
  const published = method === "PUT";
  const teamBot = {
    botId: BOT,
    name: "Support desk",
    title: "",
    roleDescription: "Answers customers' questions.",
    mine: true,
    audience: "team",
    publishedAt: ago(0),
    assigned: false,
    visibleToTeam: true,
    people: [],
    teams: [],
    groups: [],
    assignedGroups: [],
  };
  answers[`${ORG}/team-bots`] = {
    teamBots: published ? [teamBot] : [],
    nextCursor: null,
  };
  access.openToEveryone = published;
  return published
    ? Response.json({
        teamBot,
        sharedApps: { approved: [], needsApproval: [] },
      })
    : new Response(null, { status: 204 });
}

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  ).pathname;
  if (publishing && path === `${ORG}/team-bots/${BOT}`)
    return publish(init?.method ?? "GET");
  const body = answers[path];
  if (body === undefined) {
    unanswered.add(path);
    return Response.json(
      { title: "Not Found", status: 404, detail: "Not here." },
      { status: 404, headers: { "content-type": "application/problem+json" } },
    );
  }
  return Response.json(body);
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
  ...(monthly ? { licenceStatus: true } : {}),
});
queryClient.setQueryData(deploymentKeys.botAdmin("default"), true);
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u-dana",
  name: "Dana Reyes",
  email: "dana@example.com",
  role: "admin",
});
queryClient.setQueryData(organizationKeys.mine(), {
  organizations: [
    { id: "default", name: "CopilotKit", active: true, role: "admin" },
  ],
  canCreate: false,
  currentId: "default",
});
queryClient.setQueryDefaults(["models"], { staleTime: Infinity });
queryClient.setQueryData(modelKeys.catalogue, MODELS);

/** As the Bot admin layout draws a page: beside the sidebar, in a column of its own. */
function Page({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-svh min-w-0 flex-1 bg-background">
      <div className="flex min-w-0 flex-1 flex-col" data-page="ready">
        {children}
      </div>
    </div>
  );
}

const rootRoute = createRootRoute({ component: Outlet });
const page = (path: string, component: () => ReactNode) =>
  createRoute({ getParentRoute: () => rootRoute, path, component });
/** Each tab as its route draws it: the same component, so what is mounted here is what ships. */
const tab = (
  id: BotAdminTab,
  body: (agent: AgentProfile) => ReactNode,
  width?: "wide",
) =>
  page(
    id === "overview" ? "/bot-admin/$botId" : `/bot-admin/$botId/${id}`,
    () => (
      <Page>
        <BotAdminBotPage botId={BOT} tab={id} width={width}>
          {body}
        </BotAdminBotPage>
      </Page>
    ),
  );
const routes = [
  page("/bot-admin", () => (
    <Page>
      <BotAdminHome />
    </Page>
  )),
  tab("overview", (agent) => <BotAdminOverview agent={agent} />),
  tab("skills", (agent) => <BotAdminSkillsTab agent={agent} />, "wide"),
  tab("routines", (agent) => <BotAdminRoutinesTab agent={agent} />),
  tab("connectors", (agent) => <BotAdminConnectorsTab agent={agent} />),
  tab("sharing", (agent) => <BotAdminSharingTab agent={agent} />),
  tab("activity", (agent) => <BotAdminActivityTab agent={agent} />),
];
/**
 * `&redesign=1`: the same screens in the new design, drawn inside Bot admin's own frame
 * (`BotAdminFrame`) as its route draws them: in Settings' frame for an organization admin, or with
 * the folder tree in the second column for `&who=delegate`, somebody who looks after Bots without
 * being an organization admin. Settings' and Admin's own pages are here only as addresses its
 * navigation links to.
 */
const redesign = new URLSearchParams(location.search).has("redesign");
const delegate = new URLSearchParams(location.search).get("who") === "delegate";
/* Whether the organization has the new design, already answered as the app's shell has it by the
 * time Bot admin opens: off for today's screens, on for `&redesign=1`. */
queryClient.setQueryData(deploymentKeys.redesign("default"), redesign);
if (redesign) {
  document.documentElement.dataset.redesign = "";
  if (delegate)
    queryClient.setQueryData(authKeys.currentUser(), {
      id: "u-dana",
      name: "Dana Reyes",
      email: "dana@example.com",
      role: "member",
    });
}
const frame = createRoute({
  getParentRoute: () => rootRoute,
  path: "/bot-admin",
  component: BotAdminFrame,
});
const inFrame = (path: string, component: () => ReactNode) =>
  createRoute({ getParentRoute: () => frame, path, component });
const framed = (
  id: BotAdminTab,
  body: (agent: AgentProfile) => ReactNode,
  width?: "wide",
) =>
  inFrame(id === "overview" ? "$botId" : `$botId/${id}`, () => (
    <BotAdminBotPage botId={BOT} tab={id} width={width}>
      {body}
    </BotAdminBotPage>
  ));
const redesignRoutes = [
  frame.addChildren([
    inFrame("/", BotAdminHome),
    framed("overview", (agent) => <BotAdminOverview agent={agent} />),
    framed("connectors", (agent) => <BotAdminConnectorsTab agent={agent} />),
    framed("sharing", (agent) => <BotAdminSharingTab agent={agent} />),
  ]),
  page("/settings", () => null),
  page("/admin", () => null),
];

const start =
  view === "home"
    ? "/bot-admin"
    : view === "overview" || view === "model" || view === "spend"
      ? `/bot-admin/${BOT}`
      : `/bot-admin/${BOT}/${view}`;
const router = createRouter({
  routeTree: rootRoute.addChildren(redesign ? redesignRoutes : routes),
  history: createMemoryHistory({ initialEntries: [start] }),
  // A screen that throws says why, for the test's "never drew" to print.
  defaultErrorComponent: ({ error }) => (
    <pre data-error>{String(error?.stack ?? error)}</pre>
  ),
});

// The tabs are links to the real addresses, and the page has no router history of its own to press.
(window as unknown as { openTab: (path: string) => void }).openTab = (path) =>
  void router.navigate({ to: path as never });

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      {redesign ? (
        <ThemeProvider>
          <TooltipProvider>
            <RouterProvider router={router as never} />
          </TooltipProvider>
        </ThemeProvider>
      ) : (
        <RouterProvider router={router as never} />
      )}
    </QueryClientProvider>,
  );
