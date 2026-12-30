import { ranResult } from "./settings-tool-cards-admin.calls";

/**
 * The person's-own tools' calls (`manage_my_connections`, `manage_my_membership` and the
 * `update_my_settings` additions) that settings-tool-cards-mine.fixture.tsx and
 * settings-tool-cards-mine.test.tsx draw in a conversation, each as the server answers it: waiting
 * on the person (an approval request whose target carries the tool's preview), ran (the tool's
 * structured output as the server writes it for the model), or refused (the refusal and its words).
 *
 * The outputs are shaped as the backend's tools/mine-connections.ts and mine-membership.ts answer.
 * Labels only: nothing here is, or looks like, a key, a token or a password.
 */

export type Change = {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  summary: string;
  changes: { label: string; before: string | null; after: string | null }[];
  affected?: string;
  bot?: { id: string; name: string };
};

export type MineCall = {
  id: string;
  scene:
    | "connections"
    | "membership"
    | "devices"
    | "browser"
    | "key"
    | "windows";
  ask: string;
  tool:
    | "manage_my_connections"
    | "manage_my_membership"
    | "update_my_settings"
    | "create_my_windows_computer";
  args: Record<string, unknown>;
  /** The preview while it waits, and the change it made once it ran. */
  change?: Change;
  /** The tool's own output fields, once it ran. */
  output?: Record<string, unknown>;
  state: "waiting" | "done" | "refused";
  /** What the transcript holds as the call's result, if it has one yet. */
  result?: string;
  /** Why a waiting call asks, where it isn't its tool's own reason: a routine's, say. */
  reason?: string;
};

const change = (
  summary: string,
  rows: Change["changes"],
  rest: Partial<Change> = {},
): Change => ({
  before: Object.fromEntries(rows.map((row) => [row.label, row.before])),
  after: Object.fromEntries(rows.map((row) => [row.label, row.after])),
  summary,
  changes: rows,
  ...rest,
});

const ran = (call: Omit<MineCall, "state" | "result">): MineCall => ({
  ...call,
  state: "done",
  result: ranResult({ ...call.output, ...(call.change ?? {}) }),
});

const REVOKE_KEY = change(
  'Revoke your API key "Nightly report". Anything that uses it stops working right away. You can\'t undo this: make a new key on API keys if you need one.',
  [{ label: 'API key "Nightly report"', before: "Active", after: "Revoked" }],
  { affected: "Anything that uses this key." },
);

const DISCONNECT_GMAIL = change(
  "Disconnect your Gmail account. Your Bots lose access to it everywhere. To use it again, connect it again on Apps.",
  [
    { label: "Gmail", before: "Connected", after: "Not connected" },
    { label: "Google Calendar", before: "Connected", after: "Not connected" },
  ],
  {
    affected:
      "It's one sign-in with Google Calendar, so those are disconnected too.",
  },
);

const JOIN = change(
  "Join Harbor Legal as a member. This conversation stays where it is. To switch, press your name at the foot of the sidebar and choose it.",
  [{ label: "Harbor Legal", before: "Invited as member", after: "Member" }],
);

const REMOVE_PHONE = {
  before: {
    notifications: {
      devices: [{ id: "dev_ios", label: "iOS (added 3 Dec 2026)" }],
      destinations: [
        { id: "bind_slack", label: "Slack (Scout)", botId: "bot-scout" },
      ],
    },
  },
  after: { notifications: { devices: [], destinations: [] } },
  summary:
    "Remove iOS (added 3 Dec 2026) from your devices, so it gets no more notifications. Disconnect Slack (Scout), so that Bot stops reaching you there.",
  changes: [
    {
      label: "Your devices: iOS (added 3 Dec 2026)",
      before: "Gets notifications",
      after: "Removed",
    },
    {
      label: "Connected destinations: Slack (Scout)",
      before: "Connected",
      after: "Disconnected",
    },
  ],
};

/** Checking the Ledger key, as the backend's check_key previews it: one read-only call, nothing changes. */
const LEDGER = { id: "ledger", name: "Ledger" };
const CHECK_LEDGER = change(
  "Check your Ledger key with one read-only call in your Ledger account. Nothing in Ledger changes.",
  [
    {
      label: "Ledger key",
      before: "Passed its last check, Nov 2, 2026",
      after: "Checked now",
    },
  ],
);
const LEDGER_SCREEN = { label: "Ledger", path: "/connections/ledger" };

/** Why a change to the person's own settings asks, from a run nobody started in a conversation. */
export const UNASKED_PERSONAL_CHANGE =
  "Nobody asked for this in a conversation, so changes to your own settings ask you every time.";

/** What the Re-check route says when the app turns the key down, carried to the card as the refusal. */
export const KEY_REFUSED =
  "Ledger didn't accept the key when it was checked. Nothing was disconnected. Press Re-check again in a few minutes, or disconnect and connect again with a new key.";

const SCOUT = { id: "bot-scout", name: "Scout" };
const SCOUT_COMPUTER = { label: "Computer", path: "/bots/bot-scout/computer" };

/** Signing Scout out of GitHub, as the backend's sign_out_of_site previews it. */
const SIGN_OUT_GITHUB = change(
  "Sign Scout's browser out of github.com. To use it again, sign Scout in again. It isn't signed out of Google or another account the site signed you in with.",
  [
    {
      label: "Scout's browser: github.com",
      before: "Signed in",
      after: "Signed out",
    },
  ],
  { bot: SCOUT },
);

/** The sites Scout's browser is signed in to, as the Bot's Computer page lists them. */
export const SIGN_INS_OUTPUT = {
  action: "list_sign_ins",
  summary: "Scout is signed in to 3 sites in its browser.",
  signIns: {
    bot: SCOUT,
    sites: [
      {
        site: "https://github.com",
        host: "github.com",
        signedInAt: "2026-12-08T09:00:00.000Z",
      },
      {
        site: "https://carrier-portal.northwind-freight.example",
        host: "carrier-portal.northwind-freight.example",
        signedInAt: "2026-12-02T09:00:00.000Z",
      },
      {
        site: "https://admin.quarterly-reconciliation.northwind-freight.example",
        host: "admin.quarterly-reconciliation.northwind-freight.example",
        signedInAt: "2025-11-14T09:00:00.000Z",
      },
    ],
  },
  screen: SCOUT_COMPUTER,
};

export const LIST_OUTPUT = {
  action: "list",
  summary:
    "You have 3 apps, 1 AI of your own, 2 API keys, 1 saved login, 1 Recorder browser and 1 folder connected. 2 apps added for you aren't connected yet: Google Drive and Linear.",
  // Apps an admin added for everybody that Dana hasn't connected yet.
  toConnect: [
    { id: "google-drive", name: "Google Drive" },
    { id: "composio-linear", name: "Linear" },
  ],
  apps: [
    {
      id: "gmail",
      name: "Gmail",
      connectedAt: "2026-11-02T09:00:00.000Z",
      needsReconnect: false,
    },
    {
      id: "notion",
      name: "Notion",
      connectedAt: "2026-11-10T09:00:00.000Z",
      needsReconnect: false,
    },
    {
      id: "composio-salesforce",
      name: "Salesforce",
      connectedAt: "2026-10-21T09:00:00.000Z",
      needsReconnect: true,
    },
  ],
  ai: [
    {
      id: "ai_anthropic",
      provider: "Anthropic",
      providerId: "anthropic",
      model: "claude-sonnet-4-5",
      isDefault: true,
      ready: true,
    },
  ],
  apiKeys: [
    {
      id: "key_nightly",
      name: "Nightly report",
      createdAt: "2026-11-20T09:00:00.000Z",
      expiresAt: null,
      lastUsedAt: "2026-12-05T22:00:00.000Z",
    },
    {
      id: "key_sheets",
      name: "Sheets sync for the quarterly freight reconciliation workbook",
      createdAt: "2026-10-01T09:00:00.000Z",
      expiresAt: "2027-01-01T09:00:00.000Z",
      lastUsedAt: null,
    },
  ],
  savedLogins: [
    {
      id: "login_portal",
      site: "carrier-portal.northwind-freight.example",
      username: "dana.whitfield@northwind.example",
      lastUsedAt: "2026-12-01T10:00:00.000Z",
    },
  ],
  browsers: [
    {
      id: "rec_chrome",
      label: "Chrome on Dana's MacBook",
      via: "web",
      connectedAt: "2026-11-12T09:00:00.000Z",
      recording: false,
      lastUsedAt: "2026-12-04T10:00:00.000Z",
    },
  ],
  folders: [
    {
      id: "grant_invoices",
      folder: "Invoices 2026",
      botId: "bot-scout",
      botName: "Scout",
    },
  ],
  screen: { label: "Apps", path: "/connections" },
};

/** Creating the person's own Windows computer, as the server's create_my_windows_computer previews it. */
const CREATE_WINDOWS = {
  before: { windowsComputer: null },
  after: { windowsComputer: "creating" },
  summary:
    "Create your Windows computer. It takes a few minutes to be ready, and your organization pays for it while it runs.",
  changes: [
    { label: "Your Windows computer", before: null, after: "Being created" },
  ],
} as unknown as Change;

/** Why a Windows computer wasn't created, in the server's words: the organization keeps it to admins. */
export const WINDOWS_SELF_SERVICE_OFF =
  "An administrator creates Windows computers in this organization. Ask one to create yours, or connect your own.";

export const MINE_CALLS: MineCall[] = [
  ran({
    id: "call-list",
    scene: "connections",
    ask: "What have I connected?",
    tool: "manage_my_connections",
    args: { action: "list" },
    output: LIST_OUTPUT,
  }),
  {
    id: "call-revoke-waiting",
    scene: "connections",
    ask: "Revoke my Nightly report key.",
    tool: "manage_my_connections",
    args: { action: "revoke_api_key", id: "Nightly report" },
    change: REVOKE_KEY,
    state: "waiting",
  },
  ran({
    id: "call-revoke-done",
    scene: "connections",
    ask: "Allowed.",
    tool: "manage_my_connections",
    args: { action: "revoke_api_key", id: "Nightly report" },
    change: REVOKE_KEY,
    output: {
      action: "revoke_api_key",
      done: {
        kind: "api_key",
        label: "Nightly report",
        detail: "Anything that used it stops working right away.",
      },
      screen: { label: "API keys", path: "/settings/api-keys" },
    },
  }),
  ran({
    id: "call-disconnect-done",
    scene: "connections",
    ask: "Disconnect Gmail.",
    tool: "manage_my_connections",
    args: { action: "disconnect_app", id: "Gmail" },
    change: DISCONNECT_GMAIL,
    output: {
      action: "disconnect_app",
      done: {
        kind: "app",
        label: "Gmail",
        detail: "Your Bots lose access to it everywhere.",
      },
      screen: { label: "Gmail", path: "/connections/gmail" },
    },
  }),
  {
    id: "call-reset-refused",
    scene: "connections",
    ask: "Reset Scout's browser every night.",
    tool: "manage_my_connections",
    args: { action: "reset_bot_browser", id: "Scout" },
    state: "refused",
    result:
      "Refused. This cuts off something of yours, so it only happens when you ask for it in a conversation. Nobody asked for it here, so it wasn't done.",
  },
  ran({
    id: "call-sign-ins",
    scene: "browser",
    ask: "Which sites are you signed in to?",
    tool: "manage_my_connections",
    args: { action: "list_sign_ins" },
    output: SIGN_INS_OUTPUT,
  }),
  {
    id: "call-sign-out-waiting",
    scene: "browser",
    ask: "Sign out of GitHub.",
    tool: "manage_my_connections",
    args: { action: "sign_out_of_site", id: "github.com" },
    change: SIGN_OUT_GITHUB,
    state: "waiting",
  },
  ran({
    id: "call-sign-out-done",
    scene: "browser",
    ask: "Allowed.",
    tool: "manage_my_connections",
    args: { action: "sign_out_of_site", id: "github.com" },
    change: SIGN_OUT_GITHUB,
    output: {
      action: "sign_out_of_site",
      done: {
        kind: "site",
        label: "github.com",
        detail: "Scout has to be signed in again to use it.",
      },
      screen: SCOUT_COMPUTER,
    },
  }),
  {
    id: "call-sign-out-refused",
    scene: "browser",
    ask: "Sign Scout out of the carrier portal every Friday.",
    tool: "manage_my_connections",
    args: {
      action: "sign_out_of_site",
      bot: "Scout",
      id: "carrier-portal.northwind-freight.example",
    },
    state: "refused",
    result:
      "Refused. This cuts off something of yours, so it only happens when you ask for it in a conversation. Nobody asked for it here, so it wasn't done.",
  },
  ran({
    id: "call-orgs",
    scene: "membership",
    ask: "Which organizations am I in?",
    tool: "manage_my_membership",
    args: { action: "list" },
    output: {
      action: "list",
      summary: "You're in 2 organizations, with 1 invitation waiting.",
      organizations: [
        {
          id: "default",
          name: "Northwind Freight",
          role: "owner",
          current: true,
        },
        {
          id: "org_ops",
          name: "Northwind Ops",
          role: "member",
          current: false,
        },
      ],
      invitations: [
        {
          id: "inv_harbor",
          organization: "Harbor Legal",
          role: "member",
          invitedBy: "Sara Lindqvist",
          expired: false,
          expiresAt: "2026-12-11T09:00:00.000Z",
        },
        {
          id: "inv_old",
          organization: "Bayside Logistics Cooperative of the Western Seaboard",
          role: "admin",
          invitedBy: "Tom Becker",
          expired: true,
          expiresAt: "2026-10-08T09:00:00.000Z",
        },
      ],
      screen: { label: "Invitations", path: "/invitations" },
    },
  }),
  ran({
    id: "call-plan-billing",
    scene: "membership",
    ask: "Is there a card on file?",
    tool: "manage_my_membership",
    args: { action: "plan" },
    output: {
      action: "plan",
      summary: "Northwind Freight is on the plan, and its card is saved.",
      plan: {
        required: true,
        status: "active",
        cardOnFile: true,
        billingAddressNeeded: true,
      },
      screen: { label: "Organization", path: "/settings/organization" },
    },
  }),
  ran({
    id: "call-plan-declined",
    scene: "membership",
    ask: "Why can't anybody run Bots?",
    tool: "manage_my_membership",
    args: { action: "plan" },
    output: {
      action: "plan",
      summary:
        "Anyone here who has used up their free Bot runs can't run Bots. The last card was declined. Add another one on the Organization page.",
      plan: {
        required: true,
        status: "none",
        heldBack: [],
        heldBackCount: 0,
        cardOnFile: false,
        cardDeclined: true,
      },
      screen: { label: "Organization", path: "/settings/organization" },
    },
  }),
  {
    id: "call-join-waiting",
    scene: "membership",
    ask: "Accept the Harbor Legal invitation.",
    tool: "manage_my_membership",
    args: { action: "accept_invitation", id: "Harbor Legal" },
    change: JOIN,
    state: "waiting",
  },
  ran({
    id: "call-join-done",
    scene: "membership",
    ask: "Allowed.",
    tool: "manage_my_membership",
    args: { action: "accept_invitation", id: "Harbor Legal" },
    change: JOIN,
    output: {
      action: "accept_invitation",
      organization: { id: "org_harbor", name: "Harbor Legal", role: "member" },
      screen: { label: "Invitations", path: "/invitations" },
    },
  }),
  {
    id: "call-leave-refused",
    scene: "membership",
    ask: "Leave Northwind Freight.",
    tool: "manage_my_membership",
    args: { action: "leave_organization" },
    state: "refused",
    result:
      "Refused. You're the only owner of Northwind Freight, so you can't leave it. Make someone else an owner first.",
  },
  {
    id: "call-phone-waiting",
    scene: "devices",
    ask: "Stop notifications to my old iPhone and stop Scout reaching me in Slack.",
    tool: "update_my_settings",
    args: {
      notifications: {
        removeDevices: ["iOS"],
        disconnectDestinations: ["Slack Scout"],
      },
    },
    change: REMOVE_PHONE as unknown as Change,
    state: "waiting",
  },
  ran({
    id: "call-phone-done",
    scene: "devices",
    ask: "Allowed.",
    tool: "update_my_settings",
    args: {
      notifications: {
        removeDevices: ["iOS"],
        disconnectDestinations: ["Slack Scout"],
      },
    },
    change: REMOVE_PHONE as unknown as Change,
    output: {},
  }),
  // The app page's Re-check, asked for by a routine: it waits on the person with the routine's reason.
  {
    id: "call-check-key-waiting",
    scene: "key",
    ask: "Every Monday, check my Ledger key still works.",
    tool: "manage_my_connections",
    args: { action: "check_key", id: "Ledger" },
    change: CHECK_LEDGER,
    state: "waiting",
    reason: UNASKED_PERSONAL_CHANGE,
  },
  ran({
    id: "call-check-key-done",
    scene: "key",
    ask: "Is my Ledger key still good?",
    tool: "manage_my_connections",
    args: { action: "check_key", id: "Ledger" },
    change: CHECK_LEDGER,
    output: {
      action: "check_key",
      summary: CHECK_LEDGER.summary,
      done: {
        kind: "key_check",
        label: "Ledger",
        detail:
          "Your Ledger key works. It answered a read-only check just now.",
      },
      screen: LEDGER_SCREEN,
      keyCheck: {
        app: LEDGER,
        verified: true,
        verifiedAt: "2026-12-11T09:30:00.000Z",
        checkedWith: "LEDGER_LIST_ACCOUNTS",
      },
    },
  }),
  {
    id: "call-check-key-refused",
    scene: "key",
    ask: "Check it again.",
    tool: "manage_my_connections",
    args: { action: "check_key", id: "Ledger" },
    state: "refused",
    result: `Refused. ${KEY_REFUSED}`,
  },
  {
    id: "call-windows-waiting",
    scene: "windows",
    ask: "Create my Windows computer.",
    tool: "create_my_windows_computer",
    args: {},
    change: CREATE_WINDOWS,
    state: "waiting",
  },
  ran({
    id: "call-windows-done",
    scene: "windows",
    ask: "Allowed.",
    tool: "create_my_windows_computer",
    args: {},
    change: CREATE_WINDOWS,
    output: {
      state: "creating",
      screen: { label: "Windows computer", path: "/windows-computer" },
    },
  }),
  {
    id: "call-windows-refused",
    scene: "windows",
    ask: "Make me a Windows computer.",
    tool: "create_my_windows_computer",
    args: {},
    state: "refused",
    result: `Refused. ${WINDOWS_SELF_SERVICE_OFF}`,
  },
];

/** Why each tool's approval asks every time, as the server says it. */
const ASKS: Record<MineCall["tool"], string> = {
  manage_my_connections:
    "This cuts off something of yours, so it asks you every time.",
  manage_my_membership:
    "This changes which organizations you're in, so it asks you every time.",
  update_my_settings:
    "This stops your Bots reaching you, so it asks you every time.",
  create_my_windows_computer:
    "It starts a Windows computer in the cloud, which your organization pays for.",
};

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function mineWaitingRequests(): unknown[] {
  return MINE_CALLS.filter((call) => call.state === "waiting").map((call) => ({
    id: `approval-${call.id}`,
    status: "pending",
    createdAt: "2026-12-06T10:00:00.000Z",
    action: {
      botId: "scout",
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
        reason: call.reason ?? ASKS[call.tool],
        closed: true,
      },
    },
  }));
}
