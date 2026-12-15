import { ranResult } from "./settings-tool-cards-admin.calls";

/**
 * `manage_enterprise_history`'s calls that settings-tool-cards-history-sync.fixture.tsx draws in a
 * conversation, with what the server answers for each: a list read, a change waiting on the admin
 * (an approval whose target carries the tool's preview), a change that ran (the tool's structured
 * output, as the server writes it for the model), and one refused (the refusal marker and its
 * sentence). Shared by the page and the tests that serve its approvals, so they say the same thing.
 */

export type HistoryScene =
  | "history-read"
  | "history-pause"
  | "history-disconnect";

export type HistoryChange = {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  summary: string;
  changes: { label: string; before: string | null; after: string | null }[];
  affected: string;
};

export type HistoryCall = {
  id: string;
  scene: HistoryScene;
  ask: string;
  tool: "manage_enterprise_history";
  args: Record<string, unknown>;
  change?: HistoryChange;
  output?: Record<string, unknown>;
  state: "waiting" | "done" | "refused" | "running";
  result?: string;
};

const ORGANIZATION = "Northwind Freight";
const HOUR = 3_600_000;
/** Times as the screen reads them, relative to when the test runs. */
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();

const COUNTS = {
  people: 38,
  peopleSkipped: 4,
  conversationsAdded: 112,
  conversationsUpdated: 27,
  conversationsUnchanged: 1904,
  conversationsSkipped: 0,
  botsAdded: 0,
  botsUpdated: 3,
};

/** Claude Enterprise, syncing every hour, as Admin, Enterprise history reads it. */
export const CLAUDE_SYNC = {
  source: "claude-enterprise",
  name: "Claude Enterprise",
  state: "active",
  running: false,
  keyHint: "…Pq7R",
  workspaceId: null,
  connectedAt: ago(9 * 24 * HOUR),
  nextSyncAt: ahead(0.6 * HOUR),
  lastSucceededAt: ago(0.4 * HOUR),
  lastSync: {
    startedAt: ago(0.42 * HOUR),
    finishedAt: ago(0.4 * HOUR),
    outcome: "succeeded",
    error: null,
    counts: COUNTS,
  },
};

/** ChatGPT Enterprise, whose last sync failed. */
export const CHATGPT_SYNC = {
  source: "chatgpt-enterprise",
  name: "ChatGPT Enterprise",
  state: "active",
  running: false,
  keyHint: "…Zt4k",
  workspaceId: "ws_northwind_freight_prod",
  connectedAt: ago(3 * 24 * HOUR),
  nextSyncAt: ahead(0.1 * HOUR),
  lastSucceededAt: ago(5 * HOUR),
  lastSync: {
    startedAt: ago(1.1 * HOUR),
    finishedAt: ago(1 * HOUR),
    outcome: "failed",
    error:
      "ChatGPT Enterprise refused the key. Create a new one in the ChatGPT admin console and replace it.",
    counts: { ...COUNTS, conversationsAdded: 0, conversationsUpdated: 0 },
  },
};

const PAUSED_CLAUDE = { ...CLAUDE_SYNC, state: "paused", nextSyncAt: null };
/** Claude Enterprise just after Sync now: its sync under way. */
const SYNCING_CLAUDE = { ...CLAUDE_SYNC, running: true };

const LIST_SCREEN = {
  label: "Enterprise history",
  path: "/admin/history-sync",
};
const CLAUDE_SCREEN = {
  label: "Claude Enterprise",
  path: "/admin/history-sync/claude-enterprise",
};

const PAUSE: HistoryChange = {
  before: { source: "claude-enterprise", state: "active" },
  after: { source: "claude-enterprise", state: "paused" },
  summary: "Pause Claude Enterprise's hourly sync",
  changes: [{ label: "Sync every hour", before: "On", after: "Off" }],
  affected: `Everyone in ${ORGANIZATION} with Claude Enterprise: nothing new comes in until it's turned back on. Conversations already brought in stay.`,
};

const DISCONNECT: HistoryChange = {
  before: {
    source: "chatgpt-enterprise",
    connected: true,
    keyHint: "…Zt4k",
  },
  after: { source: "chatgpt-enterprise", connected: false },
  summary: "Disconnect ChatGPT Enterprise",
  changes: [
    {
      label: "ChatGPT Enterprise",
      before: "Syncing every hour",
      after: "Disconnected",
    },
    { label: "Key …Zt4k", before: "Kept", after: "Deleted" },
  ],
  affected: `Everyone in ${ORGANIZATION} with ChatGPT Enterprise: no more of their conversations come in. Those already brought in stay with their people. To sync again, an admin connects it with a key.`,
};

const SYNC_NOW: HistoryChange = {
  before: { source: "claude-enterprise", syncNow: false },
  after: { source: "claude-enterprise", syncNow: true },
  summary: "Sync Claude Enterprise now",
  changes: [{ label: "Next sync", before: "On the hour", after: "Now" }],
  affected: `Everyone in ${ORGANIZATION} with Claude Enterprise: their new and changed conversations come in now. Each person sees only their own.`,
};

const ran = (call: Omit<HistoryCall, "state" | "result">): HistoryCall => ({
  ...call,
  state: "done",
  result: ranResult({ ...call.output, ...(call.change ?? {}) }),
});
const waiting = (call: Omit<HistoryCall, "state" | "result">): HistoryCall => ({
  ...call,
  state: "waiting",
});
const refused = (
  call: Omit<HistoryCall, "state" | "result">,
  reason: string,
): HistoryCall => ({ ...call, state: "refused", result: `Refused. ${reason}` });

const base = (action: string) => ({
  kind: "enterprise_history",
  action,
  organization: ORGANIZATION,
});

/** Refused for a sync that is paused, in the server's words. */
export const PAUSED_REFUSAL =
  "Claude Enterprise's hourly sync is paused. Resume it to sync now.";

export const HISTORY_CALLS: HistoryCall[] = [
  // Where each source stands, then a sync now that ran.
  ran({
    id: "call-history-list",
    scene: "history-read",
    ask: "How's our enterprise history sync doing?",
    tool: "manage_enterprise_history",
    args: { action: "list" },
    output: {
      ...base("list"),
      syncs: [CLAUDE_SYNC, CHATGPT_SYNC],
      notConnected: [],
      screens: [LIST_SCREEN],
    },
  }),
  ran({
    id: "call-history-sync-now",
    scene: "history-read",
    ask: "Sync Claude Enterprise now.",
    tool: "manage_enterprise_history",
    args: { action: "sync_now", source: "claude-enterprise" },
    change: SYNC_NOW,
    output: {
      ...base("sync_now"),
      syncs: [SYNCING_CLAUDE, CHATGPT_SYNC],
      notConnected: [],
      source: "claude-enterprise",
      screens: [CLAUDE_SCREEN],
    },
  }),

  // Pause: waiting on the admin, then made, then a sync now refused while paused.
  waiting({
    id: "call-history-pause-waiting",
    scene: "history-pause",
    ask: "Pause the Claude Enterprise sync over the migration.",
    tool: "manage_enterprise_history",
    args: { action: "pause", source: "claude-enterprise" },
    change: PAUSE,
  }),
  ran({
    id: "call-history-pause-done",
    scene: "history-pause",
    ask: "Yes, pause it.",
    tool: "manage_enterprise_history",
    args: { action: "pause", source: "claude-enterprise" },
    change: PAUSE,
    output: {
      ...base("pause"),
      syncs: [PAUSED_CLAUDE, CHATGPT_SYNC],
      notConnected: [],
      source: "claude-enterprise",
      screens: [CLAUDE_SCREEN],
    },
  }),
  refused(
    {
      id: "call-history-sync-refused",
      scene: "history-pause",
      ask: "Actually, sync it once now.",
      tool: "manage_enterprise_history",
      args: { action: "sync_now", source: "claude-enterprise" },
    },
    PAUSED_REFUSAL,
  ),

  // Disconnect: waiting on the admin, then made.
  waiting({
    id: "call-history-disconnect-waiting",
    scene: "history-disconnect",
    ask: "We've moved off ChatGPT. Disconnect it.",
    tool: "manage_enterprise_history",
    args: { action: "disconnect", source: "chatgpt-enterprise" },
    change: DISCONNECT,
  }),
  ran({
    id: "call-history-disconnect-done",
    scene: "history-disconnect",
    ask: "Allowed.",
    tool: "manage_enterprise_history",
    args: { action: "disconnect", source: "chatgpt-enterprise" },
    change: DISCONNECT,
    output: {
      ...base("disconnect"),
      syncs: [CLAUDE_SYNC],
      notConnected: ["chatgpt-enterprise"],
      source: "chatgpt-enterprise",
      screens: [LIST_SCREEN],
    },
  }),
];

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function historyWaitingRequests(): unknown[] {
  return HISTORY_CALLS.filter((call) => call.state === "waiting").map(
    (call) => ({
      id: `approval-${call.id}`,
      status: "pending",
      createdAt: "2026-12-09T10:00:00.000Z",
      action: {
        botId: "ops-bot",
        toolRef: `openbot-settings/${call.tool}`,
        effect: "write",
        scope: "openbot-settings",
        threadId: `thread-${call.scene}`,
        toolCallId: call.id,
        args: call.args,
        target: { change: call.change },
        policy: {
          behaviour: "ask",
          source: "safety",
          reason:
            call.args.action === "disconnect"
              ? "Disconnecting enterprise history asks you every time."
              : "Changing your organization always asks you first.",
          closed: true,
        },
      },
    }),
  );
}
