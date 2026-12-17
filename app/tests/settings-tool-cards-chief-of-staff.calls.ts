import { ranResult } from "./settings-tool-cards-admin.calls";

/**
 * `manage_chief_of_staff`'s calls that settings-tool-cards-chief-of-staff.fixture.tsx and
 * settings-tool-cards-chief-of-staff.test.tsx draw in a conversation, each as the server answers it:
 * waiting on the person (an approval request whose target carries the tool's preview), ran (the
 * tool's structured output as the server writes it for the model), or refused (its words).
 *
 * The outputs are shaped as the backend's tools/chief-of-staff.ts answers, from the same Chief of
 * Staff the screens' stand-in API answers (`COS_API`), so a card and its screen can be compared.
 */

const HOUR = 3_600_000;
const ago = (hours: number) =>
  new Date(Date.now() - hours * HOUR).toISOString();

/** The Bots the person uses, as the coverage route answers them. */
export const COVERAGE = [
  ["sales", "Sales", true, ago(26), true, "reports", true],
  ["support", "Support", true, ago(40), true, "reports", false],
  [
    "recruiting",
    "Recruiting pipeline for the Northwind Freight hiring push",
    false,
    null,
    true,
    "direct",
    false,
  ],
  ["finance", "Finance", false, ago(19 * 24), false, "reports", true],
].map(([botId, name, owned, lastUsedAt, enabled, route, proactive]) => ({
  botId: botId as string,
  name: name as string,
  owned: owned as boolean,
  lastUsedAt: lastUsedAt as string | null,
  enabled: enabled as boolean,
  route: route as "reports" | "direct",
  proactive: proactive as boolean,
}));

const LAST_RUN = {
  outcome: "raised",
  trigger: "schedule",
  skipReason: null,
  why: null,
  itemsRaised: 3,
  startedAt: ago(2),
  finishedAt: ago(1.98),
};

/** Tomorrow at 7:00, in the browser's time zone. */
const NEXT_SWEEP = new Date(new Date().setHours(24 + 7, 0, 0, 0)).toISOString();

/** The person's Chief of Staff, as its route answers it. */
export const STATE = {
  chiefOfStaff: {
    botId: "cos",
    name: "Chief of Staff",
    conversationId: "conv_cos",
    checkInId: "chk_cos",
    createdAt: ago(48),
    lastRun: LAST_RUN,
    nextSweepAt: NEXT_SWEEP,
    intervalMinutes: 240,
    covered: 3,
    apps: 2,
    paused: false,
    hasLooked: true,
    builtIn: true,
  },
  off: null,
};

/** The apps the person connected, as the apps route answers them: one cut off, one switched off. */
export const APPS = [
  { appId: "gmail", name: "Gmail", enabled: true, needsReconnect: false },
  {
    appId: "googledrive",
    name: "Google Drive",
    enabled: false,
    needsReconnect: false,
  },
  { appId: "slack", name: "Slack", enabled: true, needsReconnect: true },
];

export const INSTRUCTIONS_TEXT =
  "Each morning, ask every Bot you cover what it found.\n\nRaise only what needs the person today. Start every detail with Decision, Action, or For information.\n\nHold back anything a Bot can finish without them.";

export const INSTRUCTIONS = {
  text: INSTRUCTIONS_TEXT,
  version: 3,
  source: "edited",
  isDefault: false,
  createdAt: ago(1),
};

const OLDER =
  "Each morning, ask every Bot you cover what it found. Raise only what needs the person.";

export const VERSIONS = [
  INSTRUCTIONS,
  { text: OLDER, version: 2, source: "reset", createdAt: ago(48) },
  { text: OLDER, version: 1, source: "default", createdAt: ago(72) },
];

const closedItem = (
  id: string,
  botId: string,
  title: string,
  outcome: "raised" | "held",
  hours: number,
) => ({
  item: {
    id,
    botId,
    checkInId: `chk_${botId}`,
    title,
    detail: `${title}.`,
    sourceApp: "Gmail",
    sourceRef: null,
    sourceLink: null,
    status: "dismissed",
    pingId: null,
    deliveredAt: null,
    resolvedAt: null,
    createdAt: ago(hours + 1),
  },
  outcome,
  raisedAsItemId: outcome === "raised" ? `cos_${id}` : null,
  closedAt: ago(hours),
});

/** What it closed, as its route answers it. */
export const CLOSED = [
  closedItem(
    "item_renewal",
    "sales",
    "Send Acme the signed renewal",
    "raised",
    3,
  ),
  closedItem(
    "item_pipeline",
    "sales",
    "Q4 pipeline closed above target",
    "held",
    3,
  ),
  closedItem(
    "item_invoices",
    "support",
    "A customer asked about the invoices for the Rotterdam and Hamburg lanes again",
    "held",
    26,
  ),
];

const BOT_NAMES = new Map(COVERAGE.map((bot) => [bot.botId, bot.name]));

const coveredOut = (bot: (typeof COVERAGE)[number]) => ({
  botId: bot.botId,
  name: bot.name,
  owned: bot.owned,
  lastUsedAt: bot.lastUsedAt,
  covered: bot.enabled,
  route: bot.route,
  proactive: bot.proactive,
});

const CHIEF = {
  botId: STATE.chiefOfStaff.botId,
  name: STATE.chiefOfStaff.name,
  conversationId: STATE.chiefOfStaff.conversationId,
  lastRun: LAST_RUN,
  nextSweepAt: NEXT_SWEEP,
  intervalMinutes: 240,
  covered: 3,
  apps: 2,
  paused: false,
  builtIn: true,
  hasLooked: true,
};

const SCREEN = { label: "Chief of Staff", path: "/settings/chief-of-staff" };
const INSTRUCTIONS_SCREEN = {
  label: "Instructions",
  path: "/settings/chief-of-staff/instructions",
};

export const STATUS_OUTPUT = {
  action: "status",
  summary:
    "Your Chief of Staff covers 3 Bots and looks at 7:00 each morning, on your own clock.",
  setUp: true,
  off: null,
  paused: false,
  builtIn: true,
  hasLooked: true,
  chiefOfStaff: CHIEF,
  coverage: COVERAGE.map(coveredOut),
  apps: APPS,
  instructions: {
    text: INSTRUCTIONS_TEXT,
    version: 3,
    isDefault: false,
    source: "edited",
    savedAt: INSTRUCTIONS.createdAt,
  },
  screen: SCREEN,
};

export const CLOSED_OUTPUT = {
  action: "list_closed",
  summary:
    "Of the last 3 things your Bots reported, your Chief of Staff raised 1 and held back 2.",
  setUp: true,
  off: null,
  chiefOfStaff: CHIEF,
  closed: CLOSED.map((entry) => ({
    id: entry.item.id,
    botId: entry.item.botId,
    botName: BOT_NAMES.get(entry.item.botId) ?? "A Bot",
    title: entry.item.title,
    detail: entry.item.detail,
    sourceApp: entry.item.sourceApp,
    outcome: entry.outcome,
    closedAt: entry.closedAt,
    raisedAsItemId: entry.raisedAsItemId,
  })),
  raised: 1,
  heldBack: 2,
  screen: SCREEN,
};

export const INSTRUCTIONS_OUTPUT = {
  action: "get_instructions",
  summary: "Your Chief of Staff follows your version 3 of its instructions.",
  setUp: true,
  off: null,
  instructions: {
    text: INSTRUCTIONS_TEXT,
    version: 3,
    isDefault: false,
    source: "edited",
    savedAt: INSTRUCTIONS.createdAt,
  },
  versions: VERSIONS.map((one) => ({
    version: one.version,
    source: one.source,
    savedAt: one.createdAt,
    opening: one.text.replace(/\s+/g, " ").trim().slice(0, 139),
  })),
  screen: INSTRUCTIONS_SCREEN,
};

type Change = {
  before: unknown;
  after: unknown;
  summary: string;
  changes: { label: string; before: string | null; after: string | null }[];
  affected?: string;
};

export type ChiefOfStaffCall = {
  id: string;
  scene: "reads" | "changes";
  ask: string;
  args: Record<string, unknown>;
  change?: Change;
  output?: Record<string, unknown>;
  state: "waiting" | "done" | "refused";
  result?: string;
};

const SET_UP: Change = {
  before: { setUp: false },
  after: {
    setUp: true,
    coverage: [{ botId: "finance", covered: false, route: "reports" }],
  },
  summary:
    "Set up your Chief of Staff: a new Bot of yours that hears from 3 of your Bots and can ask each of them what they found. Its first look runs now, in its own conversation.",
  changes: [
    {
      label: "Chief of Staff",
      before: "Not set up",
      after:
        "Looks at 7:00 each morning, on your own clock, and when a Bot that reports to it raises something",
    },
    {
      label: "Reports to your Chief of Staff",
      before: null,
      after: "Sales and Support",
    },
    {
      label: "Reaches you directly",
      before: null,
      after: "Recruiting pipeline for the Northwind Freight hiring push",
    },
    { label: "Doesn't hear from", before: null, after: "Finance" },
  ],
  affected: "Only you. It is private to you.",
};

const COVERAGE_CHANGE: Change = {
  before: { support: { covered: true, route: "reports" } },
  after: { support: { covered: true, route: "direct" } },
  summary:
    "Change how your Chief of Staff covers Support and Finance. It can then ask Finance what it found.",
  changes: [
    {
      label: "Support",
      before: "Reports to your Chief of Staff",
      after: "Reaches you directly",
    },
    {
      label: "Finance",
      before: "Your Chief of Staff doesn't hear from it",
      after: "Reports to your Chief of Staff",
    },
  ],
  affected: "Only you.",
};

export const NEW_INSTRUCTIONS =
  "Each morning, ask every Bot you cover what it found.\n\nRaise only what needs the person today, and never more than five things. Start every detail with Decision, Action, or For information.\n\nHold back anything a Bot can finish without them.\n\nKeep back newsletters and anything from noreply addresses.";

const INSTRUCTIONS_CHANGE: Change = {
  before: { version: 3, text: INSTRUCTIONS_TEXT },
  after: { version: 4, text: NEW_INSTRUCTIONS },
  summary:
    "Change your Chief of Staff's instructions, as version 4. It follows them from its next look, and version 3 stays under History.",
  changes: [
    {
      label: "Instructions",
      before: INSTRUCTIONS_TEXT,
      after: NEW_INSTRUCTIONS,
    },
  ],
  affected: "Only you.",
};

const APPS_CHANGE: Change = {
  before: { slack: { enabled: true } },
  after: { slack: { enabled: false } },
  summary:
    "Stop your Chief of Staff reading Slack. Slack stays connected for you and your other Bots.",
  changes: [{ label: "Slack", before: "Reads it", after: "Doesn't read it" }],
  affected: "Only you.",
};

const CHOOSE_BOT_CHANGE: Change = {
  before: { botId: "cos", builtIn: true },
  after: { botId: "sales", builtIn: false },
  summary:
    "Make Sales your Chief of Staff. Its schedule, Bots, apps and instructions carry over.",
  changes: [
    { label: "Chief of Staff", before: "OpenBot's own", after: "Sales" },
  ],
  affected: "Only you.",
};

const PAUSE_CHANGE: Change = {
  before: { paused: false },
  after: { paused: true },
  summary:
    "Pause your Chief of Staff. It won't look until you start it again, and the Bots that report to it look on their own schedules.",
  changes: [{ label: "Pause", before: "Off", after: "Paused" }],
  affected: "Only you.",
};

const RESUME_CHANGE: Change = {
  before: { paused: true },
  after: { paused: false },
  summary: "Start your Chief of Staff again. Its next look is in 4 hours.",
  changes: [{ label: "Pause", before: "Paused", after: "Off" }],
  affected: "Only you.",
};

const ran = (
  call: Omit<ChiefOfStaffCall, "state" | "result">,
): ChiefOfStaffCall => ({
  ...call,
  state: "done",
  result: ranResult({ ...call.output, ...(call.change ?? {}) }),
});

export const CHIEF_OF_STAFF_CALLS: ChiefOfStaffCall[] = [
  ran({
    id: "call-status",
    scene: "reads",
    ask: "How is my Chief of Staff set up?",
    args: { action: "status" },
    output: STATUS_OUTPUT,
  }),
  ran({
    id: "call-closed",
    scene: "reads",
    ask: "What did my Chief of Staff hold back?",
    args: { action: "list_closed" },
    output: CLOSED_OUTPUT,
  }),
  ran({
    id: "call-instructions",
    scene: "reads",
    ask: "Show me my Chief of Staff's instructions.",
    args: { action: "get_instructions" },
    output: INSTRUCTIONS_OUTPUT,
  }),
  {
    id: "call-instructions-waiting",
    scene: "changes",
    ask: "Tell my Chief of Staff to raise at most five things and keep back newsletters.",
    args: { action: "change_instructions", text: NEW_INSTRUCTIONS },
    change: INSTRUCTIONS_CHANGE,
    state: "waiting",
  },
  ran({
    id: "call-set-up",
    scene: "changes",
    ask: "Set up a Chief of Staff, but leave Finance out and let Recruiting reach me directly.",
    args: {
      action: "set_up",
      bots: [
        { bot: "Finance", covered: false },
        { bot: "Recruiting", route: "direct" },
      ],
    },
    change: SET_UP,
    output: {
      action: "set_up",
      summary:
        "Your Chief of Staff is set up. Its first look is running now, in its own conversation.",
      setUp: true,
      off: null,
      chiefOfStaff: { ...CHIEF, lastRun: null },
      coverage: COVERAGE.map(coveredOut),
      screen: SCREEN,
    },
  }),
  ran({
    id: "call-coverage",
    scene: "changes",
    ask: "Let Support reach me directly, and have it cover Finance again.",
    args: {
      action: "change_coverage",
      bots: [
        { bot: "Support", route: "direct" },
        { bot: "Finance", covered: true },
      ],
    },
    change: COVERAGE_CHANGE,
    output: {
      action: "change_coverage",
      summary: "Your Chief of Staff now covers 4 Bots.",
      setUp: true,
      off: null,
      coverage: COVERAGE.map(coveredOut),
      screen: SCREEN,
    },
  }),
  ran({
    id: "call-instructions-done",
    scene: "changes",
    ask: "Allowed.",
    args: { action: "change_instructions", text: NEW_INSTRUCTIONS },
    change: INSTRUCTIONS_CHANGE,
    output: {
      action: "change_instructions",
      summary:
        "Your Chief of Staff follows version 4 of its instructions from its next look.",
      setUp: true,
      off: null,
      instructions: {
        text: NEW_INSTRUCTIONS,
        version: 4,
        isDefault: false,
        source: "edited",
        savedAt: ago(0),
      },
      screen: INSTRUCTIONS_SCREEN,
    },
  }),
  {
    id: "call-reset-refused",
    scene: "changes",
    ask: "Reset its instructions from the check-in.",
    args: { action: "reset_instructions" },
    state: "refused",
    result:
      "Refused. This changes what your Chief of Staff does on its own each morning, so it only happens when you ask for it in a conversation. Nobody asked for it here, so it wasn't done. Your Bot won't try it another way, through OpenBot's screens or anything else, so ask for it in a conversation.",
  },
  ran({
    id: "call-apps",
    scene: "changes",
    ask: "Stop my Chief of Staff reading Slack.",
    args: { action: "change_apps", apps: [{ app: "Slack", enabled: false }] },
    change: APPS_CHANGE,
    output: {
      action: "change_apps",
      summary: "Your Chief of Staff now reads 1 of your apps.",
      setUp: true,
      off: null,
      apps: APPS.map((app) =>
        app.appId === "slack" ? { ...app, enabled: false } : app,
      ),
      screen: SCREEN,
    },
  }),
  ran({
    id: "call-choose-bot",
    scene: "changes",
    ask: "Make Sales my Chief of Staff.",
    args: { action: "choose_bot", bot: "Sales" },
    change: CHOOSE_BOT_CHANGE,
    output: {
      action: "choose_bot",
      summary: "Sales is now your Chief of Staff.",
      setUp: true,
      off: null,
      builtIn: false,
      chiefOfStaff: {
        ...CHIEF,
        botId: "sales",
        name: "Sales",
        conversationId: "conv_sales",
        builtIn: false,
      },
      screen: SCREEN,
    },
  }),
  ran({
    id: "call-pause",
    scene: "changes",
    ask: "Pause my Chief of Staff for now.",
    args: { action: "pause" },
    change: PAUSE_CHANGE,
    output: {
      action: "pause",
      summary:
        "Your Chief of Staff is paused. It won't look until you start it again.",
      setUp: true,
      off: null,
      paused: true,
      chiefOfStaff: { ...CHIEF, paused: true, nextSweepAt: null },
      screen: SCREEN,
    },
  }),
  ran({
    id: "call-resume",
    scene: "changes",
    ask: "Start my Chief of Staff again.",
    args: { action: "resume" },
    change: RESUME_CHANGE,
    output: {
      action: "resume",
      summary: "Your Chief of Staff looks again, every 4 hours.",
      setUp: true,
      off: null,
      paused: false,
      chiefOfStaff: CHIEF,
      screen: SCREEN,
    },
  }),
];

/** Why its approval asks every time, as the server says it. */
const ASKS =
  "This changes what your Chief of Staff does on its own each morning, so it asks you every time.";

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function chiefOfStaffWaitingRequests(): unknown[] {
  return CHIEF_OF_STAFF_CALLS.filter((call) => call.state === "waiting").map(
    (call) => ({
      id: `approval-${call.id}`,
      status: "pending",
      createdAt: "2026-12-09T10:00:00.000Z",
      action: {
        botId: "scout",
        toolRef: "openbot-settings/manage_chief_of_staff",
        effect: "write",
        scope: "openbot-settings",
        threadId: `thread-${call.scene}`,
        toolCallId: call.id,
        args: call.args,
        target: { change: call.change },
        policy: {
          behaviour: "ask",
          source: "safety",
          reason: ASKS,
          closed: true,
        },
      },
    }),
  );
}

/** The Bots the person's list holds, with the looks the sidebar draws them with. */
export const BOTS = [
  ...COVERAGE.map((bot) => ({
    id: bot.botId,
    name: bot.name,
    avatarSeed: `${bot.botId}-seed`,
  })),
  { id: "cos", name: "Chief of Staff", avatarSeed: "cos-seed" },
];

/** The Chief of Staff's routes, as the stand-in API answers them, or undefined. */
export function cosApi(path: string): unknown {
  if (path.endsWith("/people/me/chief-of-staff")) return STATE;
  if (path.endsWith("/chief-of-staff/coverage"))
    return { coverage: COVERAGE, nextCursor: null };
  if (path.endsWith("/chief-of-staff/apps"))
    return { apps: APPS, nextCursor: null };
  if (path.endsWith("/chief-of-staff/instructions")) return INSTRUCTIONS;
  if (path.endsWith("/chief-of-staff/instructions/versions"))
    return { versions: VERSIONS, nextCursor: null };
  if (path.endsWith("/chief-of-staff/closed-items"))
    return { items: CLOSED, nextCursor: null };
  if (path.endsWith("/people/me/proactivity/activity"))
    return { looks: [ACTIVITY_LOOK], nextCursor: null };
  if (path.endsWith("/people/me/proactivity/usage")) return USAGE;
  if (path.endsWith("/people/me/morning-brief")) return MORNING_BRIEF;
  if (path.endsWith("/event-wake-ups"))
    return { eventWakeUps: [], nextCursor: null };
  return undefined;
}

const COS_BOT = { id: "cos", name: "Chief of Staff", avatarSeed: "cos-seed" };

/**
 * The same closed items as the Activity screen reads them (listProactivityActivity): the look that
 * weighed them, raising one and holding back the rest, each held one under Held back.
 */
const ACTIVITY_LOOK = {
  id: "run_cos",
  kind: "look",
  bot: COS_BOT,
  chiefOfStaff: true,
  checkInId: "chk_cos",
  startedAt: ago(3),
  finishedAt: ago(3),
  wake: { source: "schedule", event: null, fromBots: [], inFlight: null },
  round: null,
  reads: { total: 12, apps: [{ app: "Gmail", count: 12 }] },
  outcome: {
    state: "raised",
    raised: CLOSED.filter((entry) => entry.outcome === "raised").length,
    heldBack: CLOSED.filter((entry) => entry.outcome === "held").length,
    skipReason: null,
    why: null,
  },
  looks: 1,
  runNow: false,
  heldBack: CLOSED.filter((entry) => entry.outcome === "held").map((entry) => ({
    itemId: entry.item.id,
    title: entry.item.title,
    fromBot: {
      id: entry.item.botId,
      name: BOT_NAMES.get(entry.item.botId) ?? "A Bot",
      avatarSeed: `${entry.item.botId}-seed`,
    },
    raisedAnyway: false,
  })),
};

const USAGE = {
  looksPerDay: 24,
  timeZone: "Europe/London",
  today: {
    from: ago(10),
    to: ago(0),
    looks: 1,
    checkedNotWoken: 0,
    byBot: [],
    byWake: [],
  },
  week: {
    from: ago(168),
    to: ago(0),
    looks: 6,
    checkedNotWoken: 0,
    byBot: [],
    byWake: [],
  },
};

const MORNING_BRIEF = {
  enabled: true,
  time: "08:00",
  timeZone: "Europe/London",
  weekdays: [1, 2, 3, 4, 5],
  nextAt: null,
  lastAt: null,
  lastBriefId: null,
};
