import { ranResult } from "./settings-tool-cards-admin.calls";

/**
 * `manage_support_access`'s calls that settings-tool-cards-support.fixture.tsx and its tests draw in
 * a conversation, with what the server answers for each: a read, turning it on waiting on the admin
 * (an approval whose target carries the tool's preview), turning it on and off once made (the tool's
 * structured output, `{action, supportAccess, before}`), and one refused in the server's words.
 */

export type SupportScene = "support-read" | "support-on" | "support-off";

export type SupportCall = {
  id: string;
  scene: SupportScene;
  ask: string;
  tool: "manage_support_access";
  args: Record<string, unknown>;
  change?: Record<string, unknown>;
  output?: Record<string, unknown>;
  state: "waiting" | "done" | "refused";
  result?: string;
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();

const MAYA = { id: "user_maya", name: "Maya Chen" };
const OMAR = { id: "user_omar", name: "Omar Haddad" };

/** On until a time Maya picked, since two hours ago, with one support staff member in now. */
export const CURRENT_GRANT = {
  id: "grant_now",
  turnedOnBy: MAYA,
  turnedOnAt: ago(2 * HOUR),
  duration: "until",
  expiresAt: ahead(22 * HOUR),
  entries: [
    {
      id: "entry_now",
      staffName: "Priya Raman",
      staffEmail: "priya@copilotkit.ai",
      enteredAt: ago(1 * HOUR),
    },
  ],
};

/**
 * Earlier grants, from before an admin picked the end: one that ran out after a support visit, one
 * turned off early with nobody in. Each still says its length.
 */
export const RECENT_GRANTS = [
  {
    id: "grant_last_week",
    turnedOnBy: OMAR,
    turnedOnAt: ago(8 * DAY),
    duration: "4h",
    expiresAt: ago(8 * DAY - 4 * HOUR),
    endedAt: ago(8 * DAY - 4 * HOUR),
    endReason: "expired",
    entries: [
      {
        id: "entry_last_week",
        staffName: "Dan Okafor",
        staffEmail: "dan@copilotkit.ai",
        enteredAt: ago(8 * DAY - 1 * HOUR),
        endedAt: ago(8 * DAY - 2 * HOUR),
        endReason: "exited",
      },
    ],
  },
  {
    id: "grant_last_month",
    turnedOnBy: MAYA,
    turnedOnAt: ago(30 * DAY),
    duration: "7d",
    expiresAt: ago(23 * DAY),
    endedAt: ago(29 * DAY),
    endedBy: MAYA,
    endReason: "turned-off",
    entries: [],
  },
];

/** The window an end may be picked in, as the server says it with every answer. */
const WINDOW = {
  earliestExpiresAt: ahead(5 * 60_000),
  latestExpiresAt: ahead(90 * DAY),
};

export const ACCESS_ON = {
  state: "on",
  current: CURRENT_GRANT,
  ...WINDOW,
  recent: RECENT_GRANTS,
};

export const ACCESS_OFF = { state: "off", ...WINDOW, recent: RECENT_GRANTS };

/** Off again, with the grant just turned off at the head of the history. */
const ACCESS_TURNED_OFF = {
  state: "off",
  ...WINDOW,
  recent: [
    {
      ...CURRENT_GRANT,
      endedAt: ago(0),
      endedBy: MAYA,
      endReason: "turned-off",
      entries: [
        {
          ...CURRENT_GRANT.entries[0],
          endedAt: ago(0),
          endReason: "turned-off",
        },
      ],
    },
    ...RECENT_GRANTS,
  ],
};

/** A support session's refusal, in the server's words. */
export const SUPPORT_REFUSAL =
  "A support session can't open conversations, credentials or traces, or change support access.";

/**
 * When the server says the grant asked for would end: the time the person named. Seven minutes past
 * what now plus 24 hours reads here, so a card that worked an end out itself would show another time.
 */
export const PREVIEW_END = ahead(24 * HOUR + 7 * 60_000);

/**
 * The preview the server attaches to turning support access on (`change`), as manage_support_access
 * sends it: before and after are both a SupportAccess. No grant exists yet, so `after.current` holds
 * only what it would be, its length and its end.
 */
export const TURN_ON_CHANGE = {
  // The server's own sentence, its end in UTC (manage_support_access).
  summary: `Turn on support access until ${PREVIEW_END.replace("T", " ").slice(0, 16)} UTC`,
  before: ACCESS_OFF,
  after: {
    state: "on",
    current: { duration: "until", expiresAt: PREVIEW_END },
    recent: RECENT_GRANTS,
  },
};

const ran = (call: Omit<SupportCall, "state" | "result">): SupportCall => ({
  ...call,
  state: "done",
  result: ranResult({ ...call.output }),
});

export const SUPPORT_CALLS: SupportCall[] = [
  ran({
    id: "call-support-read",
    scene: "support-read",
    ask: "Is support access on?",
    tool: "manage_support_access",
    args: { action: "read" },
    output: { action: "read", supportAccess: ACCESS_ON },
  }),
  {
    id: "call-support-on-waiting",
    scene: "support-on",
    ask: "Let support in until tomorrow so they can set up our Bots.",
    tool: "manage_support_access",
    args: { action: "turn_on", expiresAt: PREVIEW_END },
    change: TURN_ON_CHANGE,
    state: "waiting",
  },
  ran({
    id: "call-support-on-done",
    scene: "support-on",
    ask: "Approved.",
    tool: "manage_support_access",
    args: { action: "turn_on", expiresAt: PREVIEW_END },
    output: { action: "turn_on", supportAccess: ACCESS_ON, before: ACCESS_OFF },
  }),
  ran({
    id: "call-support-off-done",
    scene: "support-off",
    ask: "They're done. Turn support access off.",
    tool: "manage_support_access",
    args: { action: "turn_off" },
    output: {
      action: "turn_off",
      supportAccess: ACCESS_TURNED_OFF,
      before: ACCESS_ON,
    },
  }),
  {
    id: "call-support-off-refused",
    scene: "support-off",
    ask: "Turn support access back on for a week.",
    tool: "manage_support_access",
    args: { action: "turn_on", duration: "7d" },
    state: "refused",
    result: `Refused. ${SUPPORT_REFUSAL}`,
  },
];

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function supportWaitingRequests(): unknown[] {
  return SUPPORT_CALLS.filter((call) => call.state === "waiting").map(
    (call) => ({
      id: `approval-${call.id}`,
      status: "pending",
      createdAt: "2026-12-16T10:00:00.000Z",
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
          reason: "Turning on support access asks you every time.",
          closed: true,
        },
      },
    }),
  );
}
