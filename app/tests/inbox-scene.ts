import type {
  CheckInItem,
  CheckInItemWork,
  LostBotItems,
  OrganizationPlan,
  Routine,
  TaskListEntry,
  TaskListPage,
} from "@/lib/api/generated/model";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { getGetTaskResponseMock } from "@/lib/api/generated/tasks/tasks.msw";
import { appAccess } from "./app-access-fixture";
import { botAppBody, botAppPath } from "./bot-grants-api";
import { answerBotAttention, answerBotsList } from "./bots-api";
import { conversationOf } from "./conversations-api";
import { OrganizationsServed } from "./organizations-served";

/**
 * THE INBOX'S WORLD, as the server answers it, shared by the Inbox's browser test
 * (inbox-layout-browser.test.tsx, through inbox-app.fixture.tsx) and its route test
 * (inbox-no-paid-run.test.tsx): the person's Tasks list in the new design's own scene, the finding
 * it opens on, and what every write would answer. Every body is the API's own shape (the generated
 * models), so a field the page reads that the server doesn't send fails here as it would for real.
 *
 * The scene is the design's: a Bot's finding Now ("Fix the launch email link", from Campaign
 * Manager), then six for Today: a hand-off to take over, a question, a reply to review, two
 * approvals and a task ready for review. Its day is stated (`TODAY`): the page says times of day.
 *
 * The person's Chief of Staff has never looked (`hasLooked: false`): the old Chief of Staff page
 * starts its first look, a paid run, the moment it opens. Opening Inbox must never do that, so the
 * world is the one where it would.
 */

export const ORGANIZATION = "/api/v2/organizations/default";
export const PERSON = `${ORGANIZATION}/people/me`;
export const TASK_LIST = `${PERSON}/task-list`;
export const CHIEF = `${PERSON}/chief-of-staff`;

/** The scene's day, in UTC, which the browser is set to: the design's captures say 10:51 AM. */
export const TODAY = "2026-12-31";
export const NOON = `${TODAY}T12:00:00.000Z`;
const at = (time: string) => `${TODAY}T${time}:00.000Z`;

const BOT = {
  campaign: {
    id: "campaign",
    name: "Campaign Manager",
    avatarSeed: "campaign",
  },
  operations: {
    id: "operations",
    name: "Operations",
    avatarSeed: "operations",
  },
  growth: { id: "growth", name: "Growth Analyst", avatarSeed: "growth" },
  success: { id: "success", name: "Customer Success", avatarSeed: "success" },
  sales: { id: "sales", name: "Sales", avatarSeed: "sales" },
} as const;
type BotKey = keyof typeof BOT;

/** The Bots, as the Bots list answers them, for the rail and every name the page says. */
export const BOTS = Object.values(BOT).map((bot) => ({
  ...bot,
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
}));

/** The finding: what a Bot's look raised, read whole on its own page. */
export const FINDING_ID = "find_link";
export const FINDING_ENTRY = `item:${FINDING_ID}`;
export const FINDING: CheckInItem = {
  id: FINDING_ID,
  botId: BOT.campaign.id,
  checkInId: "chk_campaign",
  title: "Fix the launch email link",
  detail:
    "The trial link in today's 2 PM email opens a missing page. I checked the published pricing page and it works. There's still time to update the draft.",
  sourceApp: "Google Drive",
  sourceRef: "googledrive/find_file",
  sourceLink: "https://drive.google.com/file/d/launch-email-test-send",
  status: "open",
  pingId: null,
  deliveredAt: null,
  resolvedAt: null,
  createdAt: at("10:51"),
  feedback: null,
  speed: "now",
  conversationId: null,
  nextSteps: ["Show me the replacement", "Draft a note to Marketing"],
  replyBotId: BOT.campaign.id,
  foundBy: "Launch readiness",
};

/** The task Work on it made of the finding, ready for review: the `result` scene's first row. */
export const RESULT_ENTRY = "task:fix_link";
export const RESULT_NOTE =
  "The new link works. The 2 PM email is unchanged. Replace /pricing-preview with /pricing, keep the campaign tags and send a test to Marketing.";
/** What Copy puts on the clipboard for it: the words its last finished turn ended with. */
export const RESULT_TEXT =
  "Replace /pricing-preview with /pricing, keep the campaign tags and send a test to Marketing.";

function entry(
  given: Partial<TaskListEntry> & { id: string; title: string },
  bot: BotKey,
  time: string,
  rank: number,
): TaskListEntry {
  return {
    kind: given.id.slice(0, given.id.indexOf(":")),
    sourceId: given.id.slice(given.id.indexOf(":") + 1),
    state: "needs_you",
    speed: "today",
    rank,
    detail: null,
    ask: "review",
    bots: [{ ...BOT[bot], role: "holder" }],
    taskId: null,
    conversationId: null,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: at(time),
    updatedAt: at(time),
    doneAt: null,
    pausedRun: null,
    feedback: null,
    ...given,
  };
}

/** For today, after what is Now: the six rows both scenes share, in the design's order. */
const TODAYS = (from: number): TaskListEntry[] => [
  entry(
    {
      id: "handoff:vendor",
      title: "Vendor contract review",
      detail: "Take control",
      ask: "input",
      conversationId: "conv_vendor",
    },
    "operations",
    "10:47",
    from,
  ),
  entry(
    {
      id: "question:signups",
      title: "Signups after the pricing launch",
      ask: "question",
      conversationId: "conv_signups",
    },
    "growth",
    "10:42",
    from + 1,
  ),
  entry(
    {
      id: "card:conv_pilot:call_pilot",
      title: "Pilot follow-ups",
      ask: "question",
      conversationId: "conv_pilot",
    },
    "success",
    "10:35",
    from + 2,
  ),
  entry(
    {
      id: "approval:share",
      title: "Share report with Marketing",
      detail: "Activation by channel",
      ask: "approval",
      conversationId: "conv_share",
    },
    "growth",
    "10:18",
    from + 3,
  ),
  entry(
    {
      id: "approval:renewals",
      title: "Send renewal reminders",
      detail: "Renewals closing this month",
      ask: "approval",
      conversationId: "conv_renewals",
    },
    "sales",
    "09:56",
    from + 4,
  ),
  entry(
    {
      id: "task:targets",
      title: "January growth targets",
      detail: "Daily target ready",
      ask: "review",
      taskId: "targets",
      conversationId: "conv_targets",
      looksDone: {
        botId: BOT.growth.id,
        note: "Daily target ready.",
        at: at("09:40"),
      },
    },
    "growth",
    "09:40",
    from + 5,
  ),
];

export type Scene = "inbox" | "result";

/** What needs the person, by scene: the finding Now (`inbox`), or the task it became (`result`). */
export function needsYou(scene: Scene): TaskListEntry[] {
  const first =
    scene === "inbox"
      ? entry(
          {
            id: FINDING_ENTRY,
            title: FINDING.title,
            detail: FINDING.detail,
            speed: "now",
            ask: "decision",
            sourceApp: FINDING.sourceApp,
            link: FINDING.sourceLink,
          },
          "campaign",
          "10:51",
          1,
        )
      : entry(
          {
            id: RESULT_ENTRY,
            title: FINDING.title,
            detail: "Correction ready",
            ask: "review",
            taskId: "fix_link",
            conversationId: "conv_fix_link",
            looksDone: {
              botId: BOT.campaign.id,
              note: RESULT_NOTE,
              at: at("10:58"),
            },
            // What its last finished turn came to, for Copy: a document it made.
            result: { text: RESULT_TEXT, label: "document" },
          },
          "campaign",
          "10:58",
          1,
        );
  return [first, ...TODAYS(2)];
}

/** Being handled and done today, for the In progress and Done tabs. */
const HANDLED: TaskListEntry[] = [
  entry(
    {
      id: "task:queue",
      title: "Sort the support queue by urgency",
      state: "being_handled",
      ask: "working",
      waitingOn: "app",
      taskId: "queue",
      conversationId: "conv_queue",
    },
    "success",
    "08:30",
    8,
  ),
];
const DONE: TaskListEntry[] = [
  entry(
    {
      id: "task:offsite",
      title: "Book the offsite venue",
      state: "done",
      ask: "working",
      taskId: "offsite",
      conversationId: "conv_offsite",
      doneAt: at("09:10"),
    },
    "operations",
    "08:05",
    9,
  ),
];

/**
 * The finding worked on in its own conversation (`World.inItsConversation`), as the server lists it:
 * under the same entry id it had for review, opening in that conversation.
 */
function workedFinding(stands: "working" | "done"): TaskListEntry {
  return entry(
    {
      id: FINDING_ENTRY,
      title: FINDING.title,
      detail: FINDING.detail,
      state: stands === "done" ? "done" : "being_handled",
      ask: stands === "done" ? "review" : "working",
      waitingOn: stands === "done" ? null : "working",
      conversationId: WORK_TASK.conversationId,
      sourceApp: FINDING.sourceApp,
      link: FINDING.sourceLink,
      doneAt: stands === "done" ? at("10:58") : null,
    },
    "campaign",
    "10:52",
    7,
  );
}

/** The Tasks list as listTaskListEntries answers it, narrowed by `state` as the server does. */
export function taskListPage(
  scene: Scene,
  url: URL,
  world?: Pick<
    World,
    | "acrossBots"
    | "additionalTasks"
    | "additionalNow"
    | "more"
    | "restored"
    | "reopened"
    | "served"
    | "answered"
    | "inItsConversation"
    | "lookAsks"
  >,
): TaskListPage {
  // What was brought back from Dismissed, or reopened, stands for review again.
  const back = [
    ...HISTORY_DISMISSED.filter((one) => world?.restored?.includes(one.id)),
    ...[...DONE, ...HISTORY_DONE].filter((one) =>
      world?.reopened?.includes(one.sourceId),
    ),
  ].map((one) => ({
    ...one,
    state: "needs_you" as const,
    doneAt: null,
    dismissedAt: null,
    day: null,
  }));
  const open = [
    ...(world?.lookAsks && !world.answered?.includes(LOOK_ENTRY)
      ? [lookEntry(world.lookAsks)]
      : []),
    ...Array.from({ length: world?.additionalTasks ?? 0 }, (_, n) =>
      entry(
        {
          id: `task:draft_${n}`,
          taskId: `draft_${n}`,
          conversationId: `conv_draft_${n}`,
          title: `Review draft ${n + 1}`,
          detail: "Draft ready",
          ...(world?.additionalNow ? { speed: "now" as const } : {}),
          looksDone: {
            botId: BOT.growth.id,
            note: "Draft ready.",
            at: at("10:15"),
          },
        },
        "growth",
        "10:15",
        n,
      ),
    ),
    ...needsYou(scene).filter(
      (one) =>
        !world?.answered?.includes(one.id) &&
        !(world?.inItsConversation && one.id === FINDING_ENTRY),
    ),
    ...(world?.more ? MORE : []),
    ...(world?.served ? [OFFLINE] : []),
    ...back,
  ];
  const finding = open.find((one) => one.id === FINDING_ENTRY);
  if (finding && world?.acrossBots)
    finding.bots = [
      { id: "cos", name: "Chief of Staff", avatarSeed: "cos", role: "holder" },
    ];
  const worked = world?.inItsConversation
    ? workedFinding(world.inItsConversation)
    : null;
  const done = [
    ...(worked?.state === "done" ? [worked] : []),
    ...DONE.filter((one) => !world?.reopened?.includes(one.sourceId)),
  ];
  const handled = [
    ...(worked?.state === "being_handled" ? [worked] : []),
    ...HANDLED,
    ...(world?.served ? [RETRYING] : []),
  ];
  const all = [...open, ...handled, ...done];
  const states = url.searchParams.getAll("state");
  const entries = states.length
    ? all.filter((one) => states.includes(one.state))
    : all;
  const start = Number(url.searchParams.get("cursor") ?? 0);
  const end = start + Number(url.searchParams.get("limit") ?? 100);
  // The Inbox's fields (S4): the person's business day, and how many are saved for Later (none).
  return {
    entries: entries.slice(start, end).map((one) => ({ ...one, later: null })),
    counts: {
      needsYou: open.length,
      beingHandled: handled.length,
      done: done.length,
      now: open.filter((one) => one.speed === "now").length,
      later: 0,
    },
    nextCursor: end < entries.length ? String(end) : null,
    day: DAY,
  } as TaskListPage;
}

/** The person's business day, as the server says it: the page never reads the device's. */
export const DAY = {
  date: TODAY,
  timeZone: "UTC",
  startsAt: `${TODAY}T00:00:00.000Z`,
  endsAt: "2027-01-01T00:00:00.000Z",
};

/**
 * WHAT CAME BEFORE, as listTaskListHistory keeps it: tasks done on earlier days, and what the person
 * dismissed from review, each with its `day`, newest first. The server pages it by its own size
 * (`HISTORY_PAGE` here, smaller than the 100 the app asks for), so a second page is read with the
 * cursor the first handed back.
 */
const HISTORY_DONE: TaskListEntry[] = [
  entry(
    {
      id: "task:deck",
      title: "Board deck numbers",
      state: "done",
      ask: "working",
      taskId: "deck",
      conversationId: "conv_deck",
      doneAt: "2026-12-30T16:20:00.000Z",
      day: "2026-12-30",
    },
    "growth",
    "08:00",
    20,
  ),
  entry(
    {
      id: "task:survey",
      title: "Send the customer survey",
      state: "done",
      ask: "working",
      taskId: "survey",
      conversationId: "conv_survey",
      doneAt: "2026-12-30T11:05:00.000Z",
      day: "2026-12-30",
    },
    "success",
    "08:00",
    21,
  ),
  entry(
    {
      id: "task:audit",
      title: "Audit the vendor invoices",
      state: "done",
      ask: "working",
      taskId: "audit",
      conversationId: "conv_audit",
      doneAt: "2026-12-22T15:00:00.000Z",
      day: "2026-12-22",
    },
    "operations",
    "08:00",
    22,
  ),
];

/** What the person dismissed from review: a finding, and a question. */
export const DISMISSED_FINDING = "item:old_pricing";
const HISTORY_DISMISSED: TaskListEntry[] = [
  entry(
    {
      id: DISMISSED_FINDING,
      title: "Old pricing page still linked",
      state: "dismissed",
      ask: "action",
      dismissedAt: "2026-12-29T10:00:00.000Z",
      day: "2026-12-29",
    },
    "campaign",
    "08:00",
    30,
  ),
  entry(
    {
      id: "question:lunch",
      title: "Team lunch on Friday?",
      state: "dismissed",
      ask: "question",
      conversationId: "conv_lunch",
      dismissedAt: "2026-12-28T12:00:00.000Z",
      day: "2026-12-28",
    },
    "operations",
    "08:00",
    31,
  ),
];

/** How many a history page holds here: small, so the second page is read with its cursor. */
export const HISTORY_PAGE = 2;

/** listTaskListHistory: done (today's and before), or dismissed (less what was brought back), a page at a time. */
function historyPage(world: World, url: URL) {
  const view = url.searchParams.get("view");
  const all =
    view === "done"
      ? [...DONE.map((one) => ({ ...one, day: TODAY })), ...HISTORY_DONE]
      : HISTORY_DISMISSED.filter((one) => !world.restored?.includes(one.id));
  const from = Number(url.searchParams.get("cursor") ?? "0") || 0;
  if (world.longHistory && view === "done") {
    for (let n = 0; n < 200; n++) {
      const day = new Date(Date.UTC(2026, 11, 27 - (n >> 1)))
        .toISOString()
        .slice(0, 10);
      all.push(
        entry(
          {
            id: `task:complete_${n}`,
            title: `Completed draft ${n + 1}`,
            taskId: `complete_${n}`,
            conversationId: `conv_complete_${n}`,
            state: "done",
            ask: "working",
            day,
            doneAt: `${day}T10:00:00.000Z`,
          },
          "growth",
          "08:00",
          30 + n,
        ),
      );
    }
  }
  const next = from + (world.longHistory ? 100 : HISTORY_PAGE);
  const page = all.slice(from, next);
  return {
    entries: page,
    nextCursor: next < all.length ? String(next) : null,
    day: DAY,
  };
}

/**
 * The other kinds the list holds (`world.more`), after the design's six for Today: a hand-off between
 * Bots that stalled with no conversation (it opens the Activity of the Bot it came from), a task the
 * person stopped (Continue), and one that couldn't finish and can't run again (no Try again).
 */
export const STALLED_HANDOFF = "handoff:quote";
export const STOPPED_TASK = "task:halted";
export const BROKEN_TASK = "task:broken";
const MORE: TaskListEntry[] = [
  entry(
    {
      id: STALLED_HANDOFF,
      title: "Quote for the renewal",
      ask: "retry",
      bots: [
        { ...BOT.sales, role: "holder" },
        { ...BOT.operations, role: "origin" },
      ],
    },
    "sales",
    "09:20",
    40,
  ),
  entry(
    {
      id: STOPPED_TASK,
      title: "Draft the press release",
      ask: "retry",
      taskId: "halted",
      conversationId: "conv_halted",
    },
    "campaign",
    "09:10",
    41,
  ),
  entry(
    {
      id: BROKEN_TASK,
      title: "Import the old CRM notes",
      ask: "retry",
      taskId: "broken",
      conversationId: "conv_broken",
    },
    "operations",
    "09:00",
    42,
  ),
];

/**
 * What the server says of a finding and of tasks (`world.served`): what the Bot read in the finding's
 * source (`excerpt`), a task stopped on an app whose account is signed out (`reconnect`), and one in
 * progress waiting out a failure that passes (`tryingAgainAt`).
 */
export const FINDING_EXCERPT =
  "Subject: Launch day: try OpenBot free\n\nStart your 14-day trial today: openbot.example/pricing-preview\n\nQuestions? Reply to this email and the team will help.";
export const OFFLINE_TASK = "task:sheet";
export const OFFLINE_APP = {
  appId: "composio-googlesheets",
  name: "Google Sheets",
};
export const RETRYING_TASK = "task:digest";
const OFFLINE: TaskListEntry = entry(
  {
    id: OFFLINE_TASK,
    title: "Update the launch tracker",
    ask: "input",
    taskId: "sheet",
    conversationId: "conv_sheet",
    reconnect: OFFLINE_APP,
  },
  "operations",
  "09:30",
  30,
);
const RETRYING: TaskListEntry = entry(
  {
    id: RETRYING_TASK,
    title: "Summarize this week's signups",
    state: "being_handled",
    ask: "working",
    waitingOn: "working",
    taskId: "digest",
    conversationId: "conv_digest",
    tryingAgainAt: at("12:05"),
  },
  "growth",
  "11:50",
  31,
);

/** A task as getTask answers it, for the ones the Inbox reads on opening a task that stopped short. */
function taskOf(id: string) {
  const task = getGetTaskResponseMock().task;
  if (id === "halted")
    return {
      task: {
        ...task,
        id,
        botId: BOT.campaign.id,
        conversationId: "conv_halted",
        status: "failed" as const,
        failedAt: at("09:10"),
        stoppedAt: at("09:10"),
        canTryAgain: true,
      },
    };
  if (id === "broken")
    return {
      task: {
        ...task,
        id,
        botId: BOT.operations.id,
        conversationId: "conv_broken",
        status: "failed" as const,
        failure: "The old CRM is no longer connected",
        failedAt: at("09:00"),
        canTryAgain: false,
      },
    };
  const done = [...DONE, ...HISTORY_DONE].find((one) => one.sourceId === id);
  if (done)
    return {
      task: {
        ...task,
        id,
        conversationId: done.conversationId ?? task.conversationId,
        status: "ready_for_review" as const,
      },
    };
  return undefined;
}

/** The organization's plan: paid with a card on file, or a free trial used up (`usedUp`). */
export function planOf(usedUp: boolean): OrganizationPlan {
  return usedUp
    ? {
        required: true,
        status: "none",
        freeRunsUsedPercent: 100,
        freeRunsAllowance: 500,
        trialEndsAt: null,
        renewsAt: null,
        addCardUrl: "/api/auth/hosted/checkout",
      }
    : {
        required: true,
        status: "active",
        cardOnFile: true,
        trialEndsAt: null,
        renewsAt: null,
        addCardUrl: null,
      };
}

/** What Work on it answers with a card on file: a conversation of its own, its Bot started on it. */
export const WORK: CheckInItemWork = {
  checkInItem: {
    ...FINDING,
    status: "started",
    conversationId: "conv_fix_link",
  },
  task: null,
  conversation: { id: "conv_fix_link", message: FINDING.title, started: true },
};

/**
 * WORK ON IT WHERE THE SERVER RUNS TASKS IN CONVERSATIONS OF THEIR OWN (`world.work`): the answer
 * names the task and its subthread, and the finding, started, names them from then on
 * (`CheckInItem.task`). Its turn is working, or was refused by the AI provider with a 400 (seen in
 * real use), in the provider's words as the server keeps them.
 */
export const WORK_TASK = {
  id: "task_fix_link",
  conversationId: "conv_fix_link",
};
export const WORK_FAILURE =
  "your AI provider refused the request: messages.0.content: text content blocks must be non-empty";
const STARTED: CheckInItem = {
  ...FINDING,
  status: "started",
  conversationId: null,
  task: WORK_TASK,
};
/** The item-work failure the server keeps, in the provider's words (not the 400 seen in real use). */
export const ITEM_WORK_FAILURE =
  "your AI provider refused the request: prompt is too long";
/** The finding back for review, its own conversation's turn having failed (`World.itemFailed`). */
export const ITEM_WORK_FAILED: CheckInItem = {
  ...FINDING,
  status: "open",
  conversationId: null,
  task: null,
  workFailure: {
    reason: ITEM_WORK_FAILURE,
    at: at("10:53"),
    conversationId: "conv_fix_link",
  },
};
export const TASK_WORK: CheckInItemWork = {
  checkInItem: STARTED,
  task: WORK_TASK,
  conversation: null,
};

/** The task Work on it made, as getTask answers it, as the world has it now. */
function workTask(world: World) {
  const task = getGetTaskResponseMock().task;
  const failed = world.work === "failed" && !world.retried;
  return {
    task: {
      ...task,
      id: WORK_TASK.id,
      botId: BOT.campaign.id,
      conversationId: WORK_TASK.conversationId,
      originConversationId: null,
      title: FINDING.title,
      origin: "check_in" as const,
      suggestionId: FINDING_ID,
      status: failed ? ("failed" as const) : ("working" as const),
      failure: failed ? WORK_FAILURE : null,
      failedAt: failed ? at("10:53") : null,
      stoppedAt: null,
      stopReason: null,
      canTryAgain: true,
      resolvedAt: null,
    },
  };
}

/** The coordinator's Bot, as the person's Bots list names it: theirs, built in. */
const COORDINATOR_BOT = {
  id: "cos",
  name: "Chief of Staff",
  avatarSeed: "cos",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

/** The subthread Work on it made, as the person's conversations list it: a Bot's, under it. */
function workConversationSummary(world?: World) {
  const bot = world?.checksWork ? COORDINATOR_BOT : BOT.campaign;
  return {
    id: WORK_TASK.conversationId,
    name: bot.name,
    botIds: [bot.id],
    threadId: "thread_fix_link",
    active: true,
    lastMessageAt: at("10:52"),
    summary: FINDING.title,
    opening: null,
    lastMessage: null,
    lastMessageBotId: null,
    createdAt: at("10:52"),
    pinned: false,
    lastReadAt: null,
    canRename: true,
    task: true,
    work: [],
    driver: "bot",
  };
}

/** One request the page made, as the server saw it. */
export type Asked = {
  method: string;
  path: string;
  search: string;
  /** The body as sent, where it was text. */
  body?: string;
};

/**
 * What starts a run, paid for by the person, or changes anything: setUpChiefOfStaff (its first
 * look), runCheckIn, startCheckInItem, workOnCheckInItem, runRoutine, runGoal, and any other write.
 * readBots is a read sent as a POST (`/bots/read`), and the only one.
 */
const READS_SENT_AS_POST = [/\/bots\/read$/];
/**
 * What the app's frame records on every page, whatever the page: that the app was opened, and the
 * product's usage events and errors. Each is a count, never a run, and none is the Inbox's.
 */
const FRAME_RECORDS = [
  /^\/api\/v2\/people\/me\/app-opens$/,
  // The chat gallery this build ships, told to the server so a Bot may draw it.
  /\/components\/announce$/,
  /\/product-events$/,
  /\/app-errors$/,
  /\/nudge-events$/,
  /\/onboarding-events$/,
];
const PAID = [
  [/\/chief-of-staff\/set-up$/, "setUpChiefOfStaff"],
  [/\/check-ins\/[^/]+\/run$/, "runCheckIn"],
  [/\/check-in-items\/[^/]+\/start$/, "startCheckInItem"],
  [/\/check-in-items\/[^/]+\/work-on$/, "workOnCheckInItem"],
  [/\/routines\/[^/]+\/run$/, "runRoutine"],
  [/\/goals\/[^/]+\/run$/, "runGoal"],
] as const;

/**
 * The chat runtime's own "what do you run" read: CopilotKit sends it as a POST to its one endpoint,
 * `{"method":"info"}`, and it runs nothing. Any other POST there (a run, a connect) is a write.
 */
function chatRuntimeInfo(one: Asked): boolean {
  if (one.path !== "/api/copilotkit") return false;
  try {
    return (
      (JSON.parse(one.body ?? "") as { method?: unknown }).method === "info"
    );
  } catch {
    return false;
  }
}

/** Each request in `asked` that starts a run or writes, named by what it is. */
export function writesIn(asked: Asked[]): string[] {
  return asked
    .filter(
      (one) =>
        one.method !== "GET" &&
        one.method !== "HEAD" &&
        !READS_SENT_AS_POST.some((read) => read.test(one.path)) &&
        !FRAME_RECORDS.some((record) => record.test(one.path)) &&
        !chatRuntimeInfo(one),
    )
    .map((one) => {
      const paid = PAID.find(([pattern]) => pattern.test(one.path));
      return `${one.method} ${one.path}${paid ? ` (${paid[1]}: starts a paid run)` : ""}`;
    });
}

/**
 * Of what nobody answered, what the Inbox itself reads: its list, Later, a finding, the plan, the
 * deployment. The frame's other reads (settings, billing, imports) are left to the frame's own tests.
 */
export function inboxReadsUnanswered(unanswered: string[]): string[] {
  return unanswered.filter((one) =>
    /\/(task-list|requests|check-in-items|plan|deployment|bots)(\/|$)/.test(
      one,
    ),
  );
}

/** The server's state for one page load. */
export type World = {
  scene: Scene;
  /** The free trial is used up and no card is on file: Bots can't run. */
  usedUp: boolean;
  /** Redesign offered to this person (getDeployment's `redesign`). */
  redesign: boolean;
  /**
   * getDeployment as an older server answers it (`older`: no `redesign` field at all), or failing
   * (`fails`: a 500 every time). Answered in full by default.
   */
  deployment?: "older" | "fails";
  /** More the deployment offers, by getDeployment's own field (`botAdmin`, `tokenUsage`...). */
  offers?: Record<string, boolean>;
  /** The checks across Bots: on (the default), proactivity off for the person, or paused. */
  checks?: "on" | "off" | "paused" | "admin-off";
  /** Bots the person can no longer use, as the first page names them (`unavailable`). None by default. */
  unavailable?: LostBotItems[];
  /** The Now finding is from Checks across Bots, which has no visible Bot. */
  acrossBots?: boolean;
  /**
   * The subthread Work on it made is the checks across Bots' own (seen in real use): its Bot is the
   * coordinator's, which the person's Bots list names as any Bot of theirs and no list draws.
   */
  checksWork?: boolean;
  /** More than a page of review tasks, before the linked task. */
  additionalTasks?: number;
  /** Those review tasks are Now, ahead of the finding: the finding sits far down the list. */
  additionalNow?: boolean;
  /** Two full history pages in front of the oldest row. */
  longHistory?: boolean;
  /** The other kinds after the design's six (`MORE`): a stalled hand-off, a task stopped, one that can't run again. */
  more?: boolean;
  /** Entries brought back from Dismissed (restoreTaskListEntry), by entry id: for review again. */
  restored?: string[];
  /** Tasks reopened (reopenTask), by task id: for review again, off Done. */
  reopened?: string[];
  /**
   * What the server says of a finding and tasks: the finding's excerpt, a task stopped on a
   * signed-out app (Reconnect), and one in progress trying again at a set time.
   */
  served?: boolean;
  /** Entries answered (answerRequest), by entry id: off For review, and their request closed. */
  answered?: string[];
  /** What each answer sent, by request id, as the server took it. */
  answers?: Record<string, unknown>;
  /**
   * Work on it makes a task in a subthread of its own (`TASK_WORK`), whose turn is working, or
   * couldn't finish (`failed`). Unset: it answers a conversation, as a server without task threads.
   */
  work?: "working" | "failed";
  /** Work on it was pressed: the finding is started, and names its task. */
  worked?: boolean;
  /** Try again was pressed on the task: it is working again. */
  retried?: boolean;
  /**
   * The started item names no task (`CheckInItem.task` absent, as a server from before answers it):
   * the task is found on the person's task list (listTasks), by its link to the finding.
   */
  unnamed?: boolean;
  /**
   * The conversations the rows are answered in are listed (listConversations), and found by their
   * words (`q`), as the server finds them. None are listed by default.
   */
  conversations?: boolean;
  /**
   * The person's routines are listed (listRoutines): Sales's renewal reminders, whose run waits on
   * the approval in `conv_renewals` with its times skipped meanwhile (`ROUTINE_SKIPPED`), and one
   * that waits on nothing. None by default.
   */
  routines?: boolean;
  /**
   * Where the item became no task (a server without task threads): the turn Work
   * on it started in the item's own conversation couldn't finish, and the server put the finding
   * back on the lists with why (`ITEM_WORK_FAILED`). Work on it, pressed again, answers that
   * conversation, started (`WORK`).
   */
  itemFailed?: boolean;
  /**
   * Where the item became no task (task threads off): Work on it started the
   * finding in its own conversation (`WORK`), and the Tasks list lists it where that work stands,
   * In progress while it runs (`working`), Done today once its Bot answered (`done`).
   */
  inItsConversation?: "working" | "done";
  /**
   * A check-in's look whose connected Bot asked with its own AG-UI interrupt, in a thread no
   * conversation shows: a card with no conversation, its request answered here (`LOOK_REQUEST`), in
   * words (`question`) or yes or no (`approval`). None by default.
   */
  lookAsks?: "question" | "approval";
};

/** The look's card and its request: the Bot's own interrupt, answered in Inbox. */
export const LOOK_ENTRY = "card:t-look:run_look:int_look";
export const LOOK_REQUEST = "req_look";
export const LOOK_ASKED = "Which city should this week's plan cover?";

function lookEntry(asks: "question" | "approval"): TaskListEntry {
  return entry(
    { id: LOOK_ENTRY, title: LOOK_ASKED, ask: asks },
    "growth",
    "10:50",
    0,
  );
}

function lookRequest(
  asks: "question" | "approval",
  state: "open" | "answered",
  answer?: unknown,
) {
  return {
    id: LOOK_REQUEST,
    version: 1,
    kind: asks,
    state,
    botId: BOT.growth.id,
    askingBotId: BOT.growth.id,
    conversationId: null,
    askedFor: "mira",
    canAnswer: state === "open",
    answeredIn: "here",
    subject: LOOK_ASKED,
    message: null,
    ...(asks === "approval"
      ? { allowedDecisions: state === "open" ? ["allow_once", "deny"] : [] }
      : {}),
    raisedAt: at("10:50"),
    updatedAt: at("10:50"),
    expiresAt: null,
    interruptId: "int_look",
    toolCallId: null,
    responseSchema:
      asks === "approval"
        ? {
            type: "object",
            properties: { approved: { type: "boolean" } },
            required: ["approved"],
          }
        : null,
    source: { kind: "interrupt", id: LOOK_ENTRY.slice("card:".length) },
    job: null,
    later: null,
    receipt:
      state === "open"
        ? null
        : {
            closedAt: NOON,
            answeredBy: "mira",
            via: "web",
            answer,
            version: 1,
            outcome: "done",
          },
  };
}

/** The routine whose run waits on "Send renewal reminders", and the times it skipped meanwhile. */
export const ROUTINE_WAITING_ENTRY = "approval:renewals";
export const ROUTINE_SKIPPED = 3;

/** listRoutines, as the server answers it: each routine in the API's own shape. */
function routinesPage(): { routines: Routine[]; nextCursor: null } {
  const routine = (given: Partial<Routine> & { id: string }): Routine => ({
    botId: BOT.sales.id,
    schedule: "Every weekday at 9:00 AM",
    cron: "0 9 * * 1-5",
    timezone: "UTC",
    instruction: "Send the renewal reminders for this month.",
    title: "Renewal reminders",
    conversation: {
      id: `conv_${given.id}`,
      name: "Sales",
      title: "Renewal reminders",
      gone: false,
      started: true,
    },
    enabled: true,
    nextRunAt: "2027-01-01T09:00:00.000Z",
    lastRun: { status: "skipped", at: at("09:00") },
    goalId: null,
    createdAt: "2026-12-01T09:00:00.000Z",
    ...given,
  });
  return {
    routines: [
      routine({
        id: "rt_renewals",
        waiting: {
          runId: "run_renewals",
          conversationId: "conv_renewals",
          since: "2026-12-28T09:00:00.000Z",
          skippedRuns: ROUTINE_SKIPPED,
        },
      }),
      routine({
        id: "rt_signups",
        botId: BOT.growth.id,
        title: "Signups digest",
        instruction: "Send the weekly signups digest.",
        lastRun: { status: "succeeded", at: at("08:00") },
      }),
    ],
    nextCursor: null,
  };
}

/**
 * The conversation each row with one is answered in, as listConversations lists it: named after its
 * Bot, its summary the row's title.
 */
function rowConversations(scene: Scene) {
  return needsYou(scene).flatMap((one) => {
    const bot = one.bots[0];
    if (!one.conversationId || !bot) return [];
    return [
      conversationOf({
        id: one.conversationId,
        name: bot.name,
        agentIds: [bot.id],
        threadId: `t-${one.conversationId}`,
        active: true,
        lastMessageAt: one.updatedAt,
        summary: one.title,
        lastMessage: null,
        lastMessageAgentId: null,
        createdAt: one.raisedAt,
        pinned: false,
        lastReadAt: one.updatedAt,
      }),
    ];
  });
}

/**
 * listConversations: the rows' conversations where the world lists them, narrowed by `q` as the
 * server narrows it (every word in the conversation's name or summary, in any case).
 */
function conversationsPage(world: World, url: URL) {
  // The rows' conversations, where listed, and Work on it's subthread once made.
  const all = [
    ...(world.conversations ? rowConversations(world.scene) : []),
    ...(world.worked ? [workConversationSummary(world)] : []),
  ];
  const words = (url.searchParams.get("q") ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const found = all.filter((one) =>
    words.every((word) =>
      `${one.name} ${one.summary}`.toLowerCase().includes(word),
    ),
  );
  return { conversations: found, nextCursor: null };
}

/** The question Growth Analyst asks in the design's scene, served as its request with two answers. */
export const QUESTION_ENTRY = "question:signups";
export const QUESTION_REQUEST = "req_signups";
export const QUESTION_ASKED =
  "Should I break down signups after the pricing launch by channel or by plan?";
export const QUESTION_CHOICES = ["By channel", "By plan"];

function questionRequest(state: "open" | "answered", answer?: unknown) {
  return {
    id: QUESTION_REQUEST,
    version: 1,
    kind: "question",
    state,
    botId: BOT.growth.id,
    askingBotId: BOT.growth.id,
    conversationId: "conv_signups",
    askedFor: "mira",
    canAnswer: state === "open",
    answeredIn: "here",
    subject: "Signups after the pricing launch",
    message: QUESTION_ASKED,
    options: QUESTION_CHOICES,
    raisedAt: at("10:42"),
    updatedAt: at("10:42"),
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id: "signups" },
    job: null,
    later: null,
    receipt:
      state === "open"
        ? null
        : {
            closedAt: NOON,
            answeredBy: "mira",
            via: "web",
            answer,
            version: 1,
            outcome: "answered",
          },
  };
}

const problem = (status: number, code: string) =>
  new Response(JSON.stringify({ status, code, title: code, detail: code }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });

/**
 * The Inbox's own reads and writes, answered as the server would. Undefined leaves the request to
 * whatever else answers the app (the frame's reads).
 */
export function answerInbox(
  world: World,
  method: string,
  url: URL,
): Response | undefined {
  const path = url.pathname;
  if (path === TASK_LIST && method === "GET")
    return Response.json({
      ...taskListPage(world.scene, url, world),
      ...(world.unavailable ? { unavailable: world.unavailable } : {}),
    });
  if (path === `${TASK_LIST}/history` && method === "GET")
    return Response.json(historyPage(world, url));
  // Bring back to review (restoreTaskListEntry): the entry, for review again where it was.
  const restoring = HISTORY_DISMISSED.find(
    (one) => path === `${TASK_LIST}/${encodeURIComponent(one.id)}/restore`,
  );
  if (restoring && method === "POST") {
    world.restored = [...(world.restored ?? []), restoring.id];
    return Response.json({
      ...restoring,
      state: "needs_you",
      dismissedAt: null,
      day: null,
    });
  }
  // A task, as getTask answers it; reopenTask, retryTask and stopTask answer it as it then stands.
  const taskPath =
    /^\/api\/v2\/organizations\/default\/tasks\/([^/]+)(?:\/(reopen|retry|stop))?$/.exec(
      path,
    );
  // The person's tasks (listTasks): Work on it's, once made.
  if (path === `${ORGANIZATION}/tasks` && method === "GET")
    return Response.json({
      tasks: world.worked ? [workTask(world).task] : [],
      nextCursor: null,
    });
  if (taskPath && taskPath[1] === WORK_TASK.id && world.worked) {
    if (!taskPath[2] && method === "GET") return Response.json(workTask(world));
    if (taskPath[2] === "retry" && method === "POST") {
      world.retried = true;
      return Response.json(workTask(world));
    }
  }
  if (taskPath) {
    const [, id = "", write] = taskPath;
    const task = taskOf(id);
    if (!task) return problem(404, "TASK_NOT_FOUND");
    if (!write && method === "GET") return Response.json(task);
    if (write === "reopen" && method === "POST") {
      world.reopened = [...(world.reopened ?? []), id];
      return Response.json({
        task: { ...task.task, status: "ready_for_review", resolvedAt: null },
      });
    }
    if (write === "retry" && method === "POST")
      return Response.json({
        task: { ...task.task, status: "working", stoppedAt: null },
      });
  }
  // The person's open requests: the design's question, until it is answered; none saved for Later.
  if (path === `${PERSON}/requests` && method === "GET") {
    const open = [
      ...(world.scene === "inbox" && !world.answered?.includes(QUESTION_ENTRY)
        ? [questionRequest("open")]
        : []),
      ...(world.lookAsks && !world.answered?.includes(LOOK_ENTRY)
        ? [lookRequest(world.lookAsks, "open")]
        : []),
    ];
    return Response.json({
      requests: open,
      counts: { open: open.length, later: 0 },
      nextCursor: null,
    });
  }
  if (
    path === `${ORGANIZATION}/check-in-items/${FINDING_ID}` &&
    method === "GET"
  )
    return Response.json({
      checkInItem: world.inItsConversation
        ? WORK.checkInItem
        : world.worked
          ? world.unnamed
            ? { ...FINDING, status: "started", conversationId: null }
            : STARTED
          : world.itemFailed
            ? ITEM_WORK_FAILED
            : world.served
              ? { ...FINDING, excerpt: FINDING_EXCERPT, openedAt: null }
              : FINDING,
    });
  // The finding's page says it was opened (markCheckInItemOpened): once, kept by the server.
  if (
    path === `${ORGANIZATION}/check-in-items/${FINDING_ID}/opened` &&
    method === "POST"
  )
    return Response.json({
      checkInItem: { ...FINDING, excerpt: FINDING_EXCERPT, openedAt: NOON },
    });
  // The app the offline task stopped on, as the Bot's Apps row reads it: signed out, Reconnect.
  if (
    world.served &&
    path === botAppPath(BOT.operations.id, OFFLINE_APP.appId) &&
    method === "GET"
  )
    return Response.json(
      botAppBody(
        appAccess({
          key: OFFLINE_APP.appId,
          displayName: OFFLINE_APP.name,
          state: "reconnect",
        }),
      ),
    );
  if (
    path === `${ORGANIZATION}/check-in-items/${FINDING_ID}/work-on` &&
    method === "POST"
  ) {
    if (!world.work) return Response.json(WORK);
    world.worked = true;
    return Response.json(TASK_WORK);
  }
  if (path === `${ORGANIZATION}/plan` && method === "GET")
    return Response.json(planOf(world.usedUp));
  // The person's routines, read for what a routine's run waits on: none unless the world lists them.
  if (path === `${ORGANIZATION}/routines` && method === "GET")
    return Response.json(
      world.routines ? routinesPage() : { routines: [], nextCursor: null },
    );
  // Whether an admin lets the person's Bots check in (`allowed`), read for the notice when it is off.
  if (path === `${ORGANIZATION}/check-ins` && method === "GET")
    return Response.json({
      checkIns: [],
      allowed: world.checks !== "admin-off",
      nextCursor: null,
    });
  // A Chief of Staff made by a read, that has never looked: opening its old page would start a look.
  if (path === CHIEF && method === "GET")
    return Response.json({
      chiefOfStaff:
        world.checks === "off"
          ? null
          : {
              botId: "cos",
              name: "Chief of Staff",
              conversationId: "conv_cos",
              checkInId: "chk_cos",
              createdAt: at("08:00"),
              lastRun: null,
              nextSweepAt: at("16:00"),
              intervalMinutes: 240,
              covered: 5,
              apps: 2,
              paused: world.checks === "paused",
              hasLooked: false,
              builtIn: true,
            },
      off: world.checks === "off" ? "person" : null,
    });
  if (path === `${CHIEF}/set-up` && method === "POST")
    return problem(409, "TEST_REFUSES_A_PAID_RUN");
  // Check now's one press: the check across Bots, queued.
  if (path === `${ORGANIZATION}/check-ins/chk_cos/run` && method === "POST")
    return Response.json({ queued: true });
  return undefined;
}

const PEOPLE = "/api/v2/people/me";

/** Northwind, the admin's one organization, as the server lists it (organizations-served.ts). */
const NORTHWIND = new OrganizationsServed([
  { id: "default", slug: "default", name: "Northwind", role: "admin" },
]);

/**
 * What the app's frame reads around the page, for a signed-in admin of one organization: who they
 * are, the deployment (offering the new design per `world.redesign`, and serving the Inbox), and
 * their Bots.
 */
export function answerFrame(
  world: World,
  method: string,
  url: URL,
  init?: RequestInit,
): Response | undefined {
  const path = url.pathname;
  if (path === `${PEOPLE}/app-opens` && method === "POST")
    return new Response(null, { status: 204 });
  if (path.endsWith("/components/announce") && method === "POST")
    return Response.json({ added: [] });
  // No chat runtime here: the frame's chat says so and goes on.
  if (path.startsWith("/api/copilotkit")) return problem(404, "NOT_FOUND");
  // A read of what OpenBot offers that fails outright (not a hold: a 503 is "Back in a moment").
  if (path === `${ORGANIZATION}/deployment` && world.deployment === "fails")
    return problem(500, "INTERNAL_ERROR");
  if (path === `${ORGANIZATION}/deployment` && world.deployment === "older") {
    const { redesign: _none, ...older } = {
      ...getGetDeploymentResponseMock(),
      edition: "team" as const,
      authProviders: ["google" as const],
      hostedSignIn: false,
      licenceStatus: false,
      ssoConfigured: false,
      ssoRequired: false,
      selfHostBanner: false,
      localEvaluation: false,
      redesign: false,
    };
    return Response.json(older);
  }
  if (path === `${ORGANIZATION}/deployment`)
    return Response.json({
      ...getGetDeploymentResponseMock(),
      edition: "team",
      authProviders: ["google"],
      hostedSignIn: false,
      licenceStatus: false,
      ssoConfigured: false,
      ssoRequired: false,
      selfHostBanner: false,
      localEvaluation: false,
      redesign: world.redesign,
      ...world.offers,
      // The server serves the Inbox, requests (Later) and a personal order: all of the page.
      inbox: true,
      requests: true,
      personalOrder: true,
    });
  const listed = NORTHWIND.answer(url, { method });
  if (listed) return Response.json(listed);
  if (path === `${PEOPLE}/invitations`)
    return Response.json({ invitations: [], nextCursor: null });
  if (path === PERSON)
    return Response.json({
      person: {
        id: "mira",
        email: "mira@northwind.example",
        name: "Mira Reyes",
        needsName: false,
        image: null,
        role: "admin",
        onboarding: { step: 3, completedAt: "2026-11-01T09:00:00.000Z" },
      },
      openbotVersion: null,
    });
  if (path === `${PERSON}/terms`)
    return Response.json({
      current: null,
      accepted: null,
      acceptanceNeeded: false,
    });
  if (path === `${ORGANIZATION}/shortened-tool-names`)
    return Response.json({ names: {} });
  if (
    (world.worked || world.inItsConversation) &&
    path === `${ORGANIZATION}/conversations/${WORK_TASK.conversationId}` &&
    method === "GET"
  )
    return Response.json({ conversation: workConversationSummary(world) });
  if (path === `${ORGANIZATION}/conversations` && method === "GET")
    return Response.json(conversationsPage(world, url));
  return (
    answerBotsList(url.href, init, {
      visible: world.checksWork ? [...BOTS, COORDINATOR_BOT] : BOTS,
    }) ?? answerBotAttention(url.href, init, { bots: [] })
  );
}

/**
 * The whole server at the fetch boundary: every request kept in `log.asked`, and anything nobody
 * answers kept in `log.unanswered` and refused as the API refuses an address it doesn't have.
 */
export async function answerServer(
  world: World,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  log: { asked: Asked[]; unanswered: string[] },
): Promise<Response> {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    typeof location === "undefined" ? "http://localhost" : location.origin,
  );
  const method = (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
  const body =
    typeof init?.body === "string"
      ? init.body
      : input instanceof Request && method !== "GET" && method !== "HEAD"
        ? await input.clone().text()
        : undefined;
  log.asked.push({
    method,
    path: url.pathname,
    search: url.search,
    ...(body === undefined ? {} : { body }),
  });
  // answerRequest: the question's answer, at the version shown; its entry leaves For review. The
  // first answer wins; another is refused as the server refuses it.
  if (
    url.pathname === `${PERSON}/requests/${QUESTION_REQUEST}/answer` &&
    method === "POST"
  ) {
    if (world.answered?.includes(QUESTION_ENTRY))
      return problem(409, "REQUEST_CLOSED");
    const given = JSON.parse(body ?? "{}") as { version?: number };
    if (given.version !== 1) return problem(409, "REQUEST_CHANGED");
    world.answered = [...(world.answered ?? []), QUESTION_ENTRY];
    world.answers = { ...world.answers, [QUESTION_REQUEST]: given };
    const { version: _, ...answer } = given;
    return Response.json(questionRequest("answered", answer));
  }
  // answerRequest on the look's request: the same, for the Bot's own interrupt answered here.
  if (
    url.pathname === `${PERSON}/requests/${LOOK_REQUEST}/answer` &&
    method === "POST" &&
    world.lookAsks
  ) {
    if (world.answered?.includes(LOOK_ENTRY))
      return problem(409, "REQUEST_CLOSED");
    const given = JSON.parse(body ?? "{}") as { version?: number };
    if (given.version !== 1) return problem(409, "REQUEST_CHANGED");
    world.answered = [...(world.answered ?? []), LOOK_ENTRY];
    world.answers = { ...world.answers, [LOOK_REQUEST]: given };
    const { version: _, ...answer } = given;
    return Response.json(lookRequest(world.lookAsks, "answered", answer));
  }
  const answered =
    answerInbox(world, method, url) ?? answerFrame(world, method, url, init);
  if (answered) return answered;
  log.unanswered.push(`${method} ${url.pathname}`);
  return problem(404, "NOT_FOUND");
}
