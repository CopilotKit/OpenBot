import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { openBotSettings } from "@/components/bot-settings/bot-settings-panel";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { chatOfPath } from "@/lib/sidebar-layout/panel-address";
import { queryClient } from "@/query-client";
import { taskOf } from "./conversations-api";
import { OrganizationsServed } from "./organizations-served";

/**
 * Bot settings in the new design's frame, for bot-settings-panel-layout.test.tsx to bundle and load
 * in a real browser: the real frame (`RedesignFrame`) around a page with one button that opens Bot
 * settings for a stand-in Bot, against a stand-in server that answers what the panel reads.
 */
const ORG = { id: "org_acme", slug: "acme", name: "Acme" };
const ORGANIZATIONS = new OrganizationsServed([{ ...ORG, role: "owner" }], {
  canCreate: true,
});
const BOT = {
  id: "growth",
  name: "Growth Analyst",
  title: "",
  roleDescription: "Signups, activation and retention",
  instructions:
    "Compare equal periods. Exclude test accounts and duplicates. Report the absolute change alongside the percentage.",
  avatarSeed: "growth-analyst",
  visibility: "private",
  hidden: false,
  pinned: false,
  systemOwned: false,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  canManage: true,
  mine: true,
  assignedToMe: false,
  builtIn: true,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  isolationActive: false,
  isolationOffReason: null,
  // Bot Admin is offered, so the server says what its owner may do with it (BotViewerAccess).
  viewerAccess: {
    role: "owner",
    canEdit: true,
    canDelete: true,
    canShare: true,
    canManageAccess: true,
    canTransferOwnership: true,
    canSeeAudit: true,
  },
};

const LISTED = [
  BOT,
  {
    ...BOT,
    id: "sales",
    name: "Sales",
    roleDescription: "Opportunities, accounts and pipeline",
    avatarSeed: "sales",
    pinned: true,
  },
  {
    ...BOT,
    id: "engineering",
    name: "Engineering",
    roleDescription: "Code and reliability",
    avatarSeed: "engineering",
  },
];
const HIDDEN = [
  {
    ...BOT,
    id: "operations",
    name: "Operations",
    roleDescription: "Vendors and purchasing",
    avatarSeed: "operations",
    hidden: true,
  },
];

/*
 * The Bot's conversations, one in each state the server says (listConversations `state`), as the
 * design's Activity lists them: three today (a time), the rest before (a date). Then how the person
 * answered an approval (`decision`): approved, and declined in one that is archived; and one with a
 * Bot's answer the person hasn't read. The layout test holds each row to them (CONVERSATION_ROWS there).
 */
type Row = {
  id: string;
  summary: string | null;
  at: string;
  state: string;
  decision?: string;
  archived?: true;
  unread?: true;
  main?: true;
  lastMessage?: string;
};
const conversationOf = (row: Row) => ({
  id: row.id,
  state: row.state,
  ...(row.decision ? { decision: row.decision } : {}),
  ...(row.archived ? { archivedAt: "2026-12-28T09:00:00Z" } : {}),
  ...(row.main ? { main: true } : {}),
  name: BOT.name,
  botIds: [BOT.id],
  threadId: `thread-${row.id}`,
  active: true,
  lastMessageAt: row.at,
  summary: row.summary,
  opening: null,
  lastMessage: row.lastMessage ?? "Done.",
  lastMessageBotId: BOT.id,
  createdAt: "2026-12-01T09:00:00Z",
  pinned: false,
  // Read when its last message came, unless the Bot's answer waits unread.
  lastReadAt: row.unread ? "2026-12-29T09:00:00Z" : row.at,
  canRename: true,
  task: false,
  work: [],
});
const CONVERSATIONS = (
  [
    {
      id: "enterprise",
      summary: "Enterprise pipeline impact",
      at: "2026-12-31T10:48:00Z",
      state: "working",
    },
    {
      id: "signups",
      summary: "Signups after the pricing launch",
      at: "2026-12-31T10:42:00Z",
      state: "input",
    },
    {
      id: "activation",
      summary: "Activation by channel",
      at: "2026-12-31T10:18:00Z",
      state: "approval",
    },
    {
      id: "trial",
      summary: "Trial conversion by cohort",
      at: "2026-12-30T09:56:00Z",
      state: "idle",
    },
    {
      id: "funnel",
      summary: "Weekly funnel report",
      at: "2026-12-29T16:05:00Z",
      state: "done",
      unread: true,
    },
    {
      id: "pricing",
      summary: "Pricing page review",
      at: "2026-12-28T11:20:00Z",
      state: "done",
      decision: "approved",
    },
    {
      id: "churn",
      summary: "Churn by plan",
      at: "2026-12-27T15:40:00Z",
      state: "done",
      decision: "declined",
      archived: true,
    },
  ] satisfies Row[]
).map(conversationOf);

/*
 * What only the new design's sidebar set holds for the Bot (listConversations `subthreads` with
 * `mainChats`, the set its search reads), which the old list leaves out: a subthread whose approval
 * the person approved, one nobody has named whose approval they declined (its Bot's question is its
 * last message, never its title: "New subthread"), and the person's main chat with the Bot, listed
 * as the sidebar lists it ("Chat with Growth Analyst"), never under a summary it once had.
 */
const SIDEBAR_ONLY = (
  [
    {
      id: "venues",
      summary: "Venue shortlist",
      at: "2026-12-31T09:30:00Z",
      state: "done",
      decision: "approved",
    },
    {
      id: "unnamed",
      summary: null,
      at: "2026-12-30T08:00:00Z",
      state: "done",
      decision: "declined",
      lastMessage: "Which day should I check the venues?",
    },
    {
      id: "main-growth",
      summary: "Pipeline notes from March",
      at: "2026-12-26T10:00:00Z",
      state: "idle",
      main: true,
    },
  ] satisfies Row[]
).map(conversationOf);

/*
 * The Bot's tasks, for Activity: one waiting on the person (Open, Stop and Mark done, under a line of
 * what it waits for and the conversation that asked for it, the row FOUND ON STAGING squeezed to
 * 140px by its actions), one working (Open and Stop), and one done (Open alone). The layout test
 * holds each row's words to a readable width (TASK_ROWS there).
 */
const TASKS = (
  [
    [
      "doors",
      "Check tonight's doors time",
      "needs_input",
      "Waiting for your answer: which venue's doors?",
    ],
    ["pricing", "Draft the pricing page copy", "working", null],
    [
      "renewal",
      "Draft a reply to Dana about the renewal",
      "ready_for_review",
      null,
    ],
  ] as const
).map(([id, title, status, next]) =>
  taskOf({
    id,
    agentId: BOT.id,
    channelId: `task-${id}`,
    threadId: `thread-task-${id}`,
    title,
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originChannelId: "enterprise",
    status,
    failure: null,
    failedAt: null,
    next,
    resolvedAt: null,
    createdAt: "2026-12-31T06:00:00Z",
    updatedAt: "2026-12-31T06:00:00Z",
  }),
);

const MEMORIES = [
  ["weekly", "Weekly reports compare equal periods.", BOT.id],
  ["exclude", "Test accounts are left out of signups.", BOT.id],
  ["short", "Prefers short answers.", null],
].map(([id, content, formedByBotId]) => ({
  id,
  content,
  provenance: formedByBotId ? BOT.name : "You",
  sourceId: null,
  enabled: true,
  reviewState: "reviewed",
  formedBy: formedByBotId ? "bot" : "person",
  formedByBotId,
  sourceApp: null,
  sourceLink: null,
  observedAt: null,
  createdAt: "2026-12-01T09:00:00Z",
  updatedAt: "2026-12-01T09:00:00Z",
}));

const ARTIFACTS = [
  ["activation-chart", "Activation by channel"],
  ["funnel-brief", "Weekly funnel brief"],
].map(([id, title]) => ({
  id,
  title,
  kind: "page",
  visibility: "private",
  owner: { id: "dana", name: "Dana Fresh" },
  source: { conversationId: "activation" },
  pinned: false,
  canEdit: true,
  canDelete: true,
  canShare: true,
  createdAt: "2026-12-28T09:30:00Z",
  updatedAt: "2026-12-28T09:30:00Z",
}));

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ status, code, title: code }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

/** The Bot's INSTRUCTIONS.md and its one skill, as getBotDetermined answers. */
const BOT_FILES = {
  botId: BOT.id,
  instructions: {
    path: "INSTRUCTIONS.md",
    supported: true,
    text: "# Growth Analyst\n\nYou answer questions about signups, activation and retention.\n\n- Compare equal periods.\n- Lead with the number, then what moved it.\n",
    edited: true,
    editedBy: { id: "maya", name: "Maya Chen" },
    editedAt: "2026-12-29T15:30:00Z",
    maxLength: 32000,
  },
  skills: [
    {
      slug: "weekly-report",
      title: "Weekly report",
      summary: "When someone asks for the weekly signups report",
      ownBot: true,
      otherBots: 0,
      files: [
        {
          path: "SKILL.md",
          bytes: 312,
          mediaType: "text/markdown",
          text: true,
        },
        {
          path: "channels.csv",
          bytes: 44,
          mediaType: "text/csv",
          text: true,
        },
      ],
      editedBy: { id: "dana", name: "Dana Fresh" },
      editedAt: "2026-12-20T09:12:00Z",
    },
  ],
};

/** The sites the Bot's browser is signed in to. */
let signIns = [
  { site: "https://folio.example", signedInAt: new Date().toISOString() },
];

const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign(answer, { preconnect: realFetch.preconnect });

async function answer(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const method = (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
  const path = url.pathname;
  const listed = ORGANIZATIONS.answer(input, init);
  if (listed) return Response.json(listed);
  const org = `/api/v2/organizations/${ORG.id}`;
  if (path === "/api/v2/organizations/default/deployment")
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      partialBotChanges: true,
      redesign: true,
      personalOrder: true,
      listFilters: true,
      botComputers: true,
      botBrowserSignIns: true,
      conversationFiles: true,
      botAdmin: true,
      // Activity reads the sidebar's set (listConversations `subthreads` with `mainChats`).
      subthreadSearch: true,
    });
  // Setup's kept pages: the Bots it may ask (Sales), what a reset would delete, and the models
  // people may use with it.
  if (method === "GET" && path === `${org}/bots/${BOT.id}/handoff`)
    return Response.json({
      enabled: true,
      canGrant: true,
      reachable: ["sales"],
      grantable: true,
    });
  if (method === "POST" && path === `${org}/bots/read`)
    return Response.json({ bots: LISTED.filter((bot) => bot.id === "sales") });
  if (method === "POST" && path === `${org}/bots/${BOT.id}/reset`)
    return Response.json({
      validateOnly: true,
      deleted: {
        conversations: 12,
        sharedConversationsKept: 2,
        memorySources: 0,
        memories: 8,
        routines: 1,
        responsibilities: 0,
        followUps: 0,
        formedMemories: 0,
        backgroundResearch: 0,
        standingApprovals: 3,
      },
    });
  if (method === "GET" && path === `${org}/bots/${BOT.id}/models`)
    return Response.json({
      botId: BOT.id,
      defaultModel: null,
      allowed: "all",
      models: [],
      chosenHere: true,
    });
  // Its computer, for Computer settings: up and idle, the person's own to pause, its browser signed
  // in to one site until it is signed out, one login saved for it, and no saved copies (the design's
  // frame of the page).
  const computer = `${org}/computers/${BOT.id}`;
  if (method === "GET" && path === computer)
    return Response.json({
      botId: BOT.id,
      state: "ready",
      activity: { state: "idle", since: null, conversation: null },
      pausable: true,
      paused: false,
    });
  if (method === "GET" && path === `${org}/people/me/saved-logins`)
    return Response.json({
      savedLogins: [
        {
          id: "login-1",
          origin: "https://ledger.example",
          username: "dana@acme.example",
          createdAt: "2026-12-20T10:00:00Z",
          updatedAt: "2026-12-20T10:00:00Z",
          lastUsedAt: null,
        },
      ],
      passwordManager: true,
      nextCursor: null,
    });
  if (method === "GET" && path === `${computer}/browser/sign-ins`)
    return Response.json({ signIns });
  if (method === "POST" && path === `${computer}/browser/sign-ins/sign-out`) {
    signIns = [];
    return Response.json({ signIns });
  }
  // What today's Computer page has beyond the design's frame: this OpenBot inside OpenBot Desktop
  // with one folder the Bot reads, the person's Windows computer, the computer losing its files in
  // five days, and (the reader is an admin) the Bot's computer in Admin.
  if (method === "GET" && path === `${org}/people/me/host-access`)
    return Response.json({
      connected: true,
      desktop: true,
      grants: [
        {
          id: "grant-1",
          botId: BOT.id,
          actorId: "dana",
          displayName: "Reports",
          ownerName: "Dana Fresh",
        },
      ],
      pending: [],
    });
  if (method === "GET" && path === `${org}/windows-computer`)
    return Response.json({
      available: true,
      connected: true,
      enrolled: true,
      control: null,
      recording: { active: false },
    });
  if (method === "GET" && path === `${computer}/retention`)
    return Response.json({
      computer: `bot:${BOT.id}`,
      removeUnusedAfterDays: 30,
      unusedSince: new Date(Date.now() - 25 * 86_400_000).toISOString(),
      removesAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      removedAt: null,
    });
  if (method === "GET" && path === `${org}/computers`)
    return Response.json({
      computers: [
        {
          computer: `bot:${BOT.id}`,
          kind: "bot",
          botId: BOT.id,
          running: true,
          startedAt: new Date().toISOString(),
        },
      ],
      isolation: "per-person",
      nextCursor: null,
    });
  if (method === "GET" && path === `${org}/conversations/chat-1/files`)
    return Response.json({ items: [], nextCursor: null });
  if (method === "GET" && path === `${computer}/workspace-snapshots`)
    return Response.json({
      computer: "person:dana",
      available: true,
      canRestore: true,
      snapshots: [],
      restore: null,
    });
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (path === `${org}/people/me`)
    return Response.json({
      person: {
        id: "dana",
        email: "dana@example.com",
        name: "Dana Fresh",
        needsName: false,
        image: null,
        role: "admin",
        onboarding: null,
      },
      openbotVersion: "main-20261231-1",
    });
  if (method === "GET" && path === `${org}/bots/${BOT.id}`)
    return Response.json({ bot: BOT });
  if (method === "GET" && path === `${org}/bots/${BOT.id}/lifecycle`)
    return Response.json({
      botId: BOT.id,
      paused: false,
      pausedAt: null,
      notify: "all",
    });
  // What it may use, for its Skills page: two skills.
  if (method === "GET" && path === `${org}/bots/${BOT.id}/grants`)
    return Response.json({
      grants: [
        ["weekly-signups", "Weekly signups", "Count signups by channel."],
        ["churn-check", "Churn check", "Compare cancellations with renewals."],
      ].map(([slug, title, summary]) => ({
        id: `skill:${slug}`,
        kind: "skill",
        ref: slug,
        action: null,
        skill: { slug, title, summary },
      })),
      nextCursor: null,
    });
  // The Bot's files, for Setup's files group (Bot Admin's determined/ folder): its INSTRUCTIONS.md,
  // edited, and one skill with SKILL.md and a reference file.
  const determined = `${org}/bots/${BOT.id}/determined`;
  if (method === "GET" && path === determined) return Response.json(BOT_FILES);
  if (method === "GET" && path === `${determined}/skills/weekly-report/file`)
    return new Response(
      url.searchParams.get("path") === "SKILL.md"
        ? "---\nname: Weekly report\ndescription: When someone asks for the weekly signups report\n---\n# Weekly report\n\nCount signups by channel for the last seven days, then compare them with the seven before.\n\n- Lead with the total.\n- Flag any channel that moved more than 20%.\n"
        : "channel,signups\nsearch,120\nreferral,48\n",
      { headers: { "content-type": "text/plain" } },
    );
  // The person's Bots, for Explore Bots: three in their list, one pinned, and one they hid.
  // Asked by section, as Explore Bots asks, each Bot is in the one section the server puts it in.
  if (method === "GET" && path === `${org}/bots`) {
    const group = url.searchParams.get("group");
    const search = url.searchParams.get("search")?.toLowerCase();
    const groupOf = (bot: { pinned?: boolean; mine?: boolean }) =>
      bot.pinned ? "pinned" : bot.mine === false ? "shared" : "mine";
    return Response.json({
      bots: (url.searchParams.get("hidden") === "true" ? HIDDEN : LISTED)
        .filter((bot) => !group || groupOf(bot) === group)
        .filter((bot) => !search || bot.name.toLowerCase().includes(search)),
      nextCursor: null,
    });
  }
  if (method === "GET" && path === `${org}/bot-order`)
    return Response.json({
      entries: LISTED.map((bot) => ({
        kind: "bot",
        bot: { botId: bot.id, pinned: bot.pinned, placed: true },
      })),
    });
  // The Bot's conversations, for Activity: the sidebar's set where asked for it (`subthreads` with
  // `mainChats`), else the old list, which leaves its subthreads and main chat out. The frame's own
  // list reads none.
  if (method === "GET" && path === `${org}/conversations`) {
    const params = url.searchParams;
    const sidebarSet =
      params.get("subthreads") === "true" && params.get("mainChats") === "true";
    return Response.json({
      conversations:
        params.get("botId") !== BOT.id
          ? []
          : sidebarSet
            ? [...CONVERSATIONS, ...SIDEBAR_ONLY]
            : CONVERSATIONS,
      nextCursor: null,
    });
  }
  // Who it is published to, for Sharing: nobody.
  if (method === "GET" && path === `${org}/team-bots`)
    return Response.json({ teamBots: [], nextCursor: null });
  // What the person's Bots remember, for Memory: two facts this Bot formed, one every Bot shares.
  if (method === "GET" && path === `${org}/people/me/memories`)
    return Response.json({ memories: MEMORIES, nextCursor: null });
  // What was made with it, for Artifacts.
  if (method === "GET" && path === `${org}/artifacts`)
    return Response.json({
      artifacts: url.searchParams.get("botId") === BOT.id ? ARTIFACTS : [],
      nextCursor: null,
    });
  /*
   * Activity's usage group, as the server answers getBotActivity (BotActivity): one routine lined
   * up and one finished, with the reads it is drawn with, the person's tasks, routines and
   * check-ins, each a whole page.
   */
  if (method === "GET" && path === `${org}/bots/${BOT.id}/activity`)
    return Response.json({
      inProgress: [],
      scheduled: [
        activityItem(
          "routine:weekly",
          "routine",
          "Monday signups digest",
          "scheduled",
          "2027-01-04T09:00:00Z",
        ),
      ],
      onDemand: [],
      completed: [
        activityItem(
          "handoff:pipeline",
          "handoff",
          "Pipeline review for Sales",
          "done",
          "2026-12-30T10:48:00Z",
          "enterprise",
        ),
      ],
      completedNextCursor: null,
    });
  if (method === "GET" && path === `${org}/tasks`)
    return Response.json({ tasks: TASKS, nextCursor: null });
  if (method === "GET" && path === `${org}/routines`)
    return Response.json({ routines: [], nextCursor: null });
  if (method === "GET" && path === `${org}/check-ins`)
    return Response.json({ checkIns: [], allowed: true, nextCursor: null });
  // People and teams' team picker: the organization's two teams, one page (listTeams, a TeamPage).
  if (method === "GET" && path === `${org}/teams`)
    return Response.json({
      teams: [
        team("team-sales", "Sales", 12, "member"),
        team("team-growth", "Growth", 5, null),
      ],
      canCreate: false,
      nextCursor: null,
    });
  /*
   * Bot Admin, which the deployment offers: who it is shared with (nobody; its owner, Dana), and
   * its Share conversations, on, everyone with access at Read (getBotAccess, getBotSharing). Her
   * full name is a long one, as a real directory's often is, so the owner's row must give it room.
   */
  if (method === "GET" && path === `${org}/bots/${BOT.id}/access`)
    return Response.json({
      botId: BOT.id,
      owner: {
        id: "dana",
        name: "Dana Fresh Whitfield-Okonkwo",
        email: "dana@example.com",
        image: null,
      },
      grants: [],
      openToEveryone: false,
      shareConversations: true,
      shareLearning: false,
      defaultConversationLevel: "read",
      defaultLearning: { teaches: false, benefits: false },
      people: [],
    });
  if (method === "GET" && path === `${org}/bots/${BOT.id}/sharing`)
    return Response.json({
      botId: BOT.id,
      shareConversations: true,
      shareLearning: false,
      conversationAudience: "everyone",
      defaultConversationLevel: "read",
      defaultLearning: { teaches: false, benefits: false },
      principals: [],
    });
  // Its audit log's changes, for Activity's Changes: Dana is the organization's admin, who may read it.
  if (method === "GET" && path === `${org}/bots/${BOT.id}/audit-log`)
    return Response.json({
      entries: [
        ["c2", "team_bot.published", "2026-12-30T10:00:00Z", "Ana Ruiz"],
        ["c1", "bot.updated", "2026-12-29T09:00:00Z", "Omar Haddad"],
      ].map(([id, eventType, at, name]) => ({
        id,
        kind: "change",
        eventType,
        at,
        actor: { type: "person", id: `user_${id}`, name },
        runId: null,
        conversation: null,
        details: {},
      })),
      nextCursor: null,
      total: 2,
      totalIsAtLeast: false,
      retention: { auditDays: 365, conversationDays: 90 },
    });
  /*
   * The person's own settings the Approvals, Memory and Notifications pages read with the Bot's, as
   * the server answers them for someone who set nothing: approvals on, no rules of their own or the
   * organization's, no memory sources, nowhere else to reach them, apps not locked down.
   */
  const settings = SETTINGS[path];
  if (method === "GET" && settings) return Response.json(settings);
  return problem(404, "NOT_FOUND");
}

const ORG_PATH = `/api/v2/organizations/${ORG.id}`;
const SETTINGS: Record<string, unknown> = {
  [`${ORG_PATH}/people/me/approval-preferences`]: {
    enabled: true,
    autoReview: false,
    hostCommands: "ask",
    effectiveHostCommands: "ask",
  },
  [`${ORG_PATH}/people/me/approval-rules`]: {
    approvalRules: [],
    nextCursor: null,
  },
  [`${ORG_PATH}/approval-settings`]: {
    enforceAutoReview: false,
    customRulesEnabled: true,
    hostCommandsCap: "allow",
    actionKinds: {},
  },
  [`${ORG_PATH}/approval-rules`]: { approvalRules: [], nextCursor: null },
  [`${ORG_PATH}/people/me/memory-sources`]: { sources: [], nextCursor: null },
  [`${ORG_PATH}/people/me/destinations`]: {
    destinations: [],
    nextCursor: null,
  },
  [`${ORG_PATH}/settings/apps`]: { lockedDown: false },
};

/** One of the organization's teams, as a member who manages none of them sees it (Team). */
function team(
  id: string,
  name: string,
  memberCount: number,
  role: "member" | "maintainer" | null,
) {
  return {
    id,
    name,
    description: null,
    parentTeamId: null,
    source: "openbot",
    memberCount,
    role,
    canManage: false,
    canMove: false,
    canDelete: false,
    createdAt: "2026-11-02T09:00:00Z",
  };
}

/** One item of a Bot's activity (BotActivityItem). */
function activityItem(
  id: string,
  kind: string,
  title: string,
  status: string,
  at: string,
  channelId: string | null = null,
) {
  return {
    id,
    kind,
    title,
    detail: null,
    status,
    at,
    channelId,
    needsYou: false,
    stoppable: false,
    cancellable: false,
    pausedRunId: null,
  };
}

/** No socket: nothing here answers one. */
class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 3;
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  close() {}
  send() {}
}
globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;

function Page() {
  const panel = useSidePanel();
  // The conversation this page is, where it is one (`/channel/<id>`).
  const chat = chatOfPath(useLocation().pathname);
  return (
    <main className="p-16">
      {chat ? (
        <button
          id="open-canvas"
          onClick={() =>
            panel.open(
              { name: "canvas", view: null, chat, bot: null },
              "Canvas",
              <p id="canvas-of">{`The canvas of ${chat}`}</p>,
            )
          }
          type="button"
        >
          Canvas
        </button>
      ) : null}
      <button
        id="open-bot-settings"
        onClick={() => openBotSettings(panel, { botId: BOT.id, chatId: null })}
        type="button"
      >
        Bot settings
      </button>
      <button
        id="open-bot-settings-in-chat"
        onClick={() =>
          openBotSettings(panel, { botId: BOT.id, chatId: "chat-1" })
        }
        type="button"
      >
        Bot settings, from a conversation
      </button>
    </main>
  );
}

const frameRoot = createRootRoute({ component: RedesignFrame });
const frameRouter = createRouter({
  routeTree: frameRoot.addChildren([
    createRoute({
      getParentRoute: () => frameRoot,
      path: "/",
      component: Page,
    }),
    // Two conversations and the Inbox, to move between as the person does, in the app.
    createRoute({
      getParentRoute: () => frameRoot,
      path: "/channel/$channelId",
      component: Page,
    }),
    createRoute({
      getParentRoute: () => frameRoot,
      path: "/inbox",
      component: Page,
    }),
  ]),
});
// A move inside the app, as a link or the sidebar makes one: `window.__goTo("/inbox")`.
(window as unknown as { __goTo: (to: string) => void }).__goTo = (to) =>
  void frameRouter.navigate({ to } as never);

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={frameRouter as never} />
    </QueryClientProvider>,
  );
