import type {
  CheckInItem,
  CheckInItemWork,
  LostBotItems,
  OrganizationPlan,
  TaskListEntry,
  TaskListPage,
} from "@/lib/api/generated/model";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { answerBotAttention, answerBotsList } from "./bots-api";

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
  sourceRef: "Launch email · Test send",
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

/** The Tasks list as listTaskListEntries answers it, narrowed by `state` as the server does. */
export function taskListPage(scene: Scene, url: URL): TaskListPage {
  const all = [...needsYou(scene), ...HANDLED, ...DONE];
  const states = url.searchParams.getAll("state");
  const entries = states.length
    ? all.filter((one) => states.includes(one.state))
    : all;
  const open = needsYou(scene);
  // The Inbox's fields (S4): the person's business day, and how many are saved for Later (none).
  return {
    entries: entries.map((one) => ({ ...one, later: null })),
    counts: {
      needsYou: open.length,
      beingHandled: HANDLED.length,
      done: DONE.length,
      now: open.filter((one) => one.speed === "now").length,
      later: 0,
    },
    nextCursor: null,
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

/** listTaskListHistory: every task done, any day, newest first; nothing dismissed. */
function historyPage(url: URL) {
  const view = url.searchParams.get("view");
  return {
    entries: view === "done" ? DONE.map((one) => ({ ...one, day: TODAY })) : [],
    nextCursor: null,
    day: DAY,
  };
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
  /** The checks across Bots: on (the default), proactivity off for the person, or paused. */
  checks?: "on" | "off" | "paused";
  /** Bots the person can no longer use, as the first page names them (`unavailable`). None by default. */
  unavailable?: LostBotItems[];
};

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
      ...taskListPage(world.scene, url),
      ...(world.unavailable ? { unavailable: world.unavailable } : {}),
    });
  if (path === `${TASK_LIST}/history` && method === "GET")
    return Response.json(historyPage(url));
  // Later (deferRequest), from the requests the dock answers: none saved for Later here.
  if (path === `${PERSON}/requests` && method === "GET")
    return Response.json({
      requests: [],
      counts: { open: 0, later: 0 },
      nextCursor: null,
    });
  if (
    path === `${ORGANIZATION}/check-in-items/${FINDING_ID}` &&
    method === "GET"
  )
    return Response.json({ checkInItem: FINDING });
  if (
    path === `${ORGANIZATION}/check-in-items/${FINDING_ID}/work-on` &&
    method === "POST"
  )
    return Response.json(WORK);
  if (path === `${ORGANIZATION}/plan` && method === "GET")
    return Response.json(planOf(world.usedUp));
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
      // The server serves the Inbox, requests (Later) and a personal order: all of the page.
      inbox: true,
      requests: true,
      personalOrder: true,
    });
  if (path === `${PEOPLE}/organizations`)
    return Response.json({
      organizations: [
        {
          id: "default",
          slug: "default",
          name: "Northwind",
          role: "admin",
          active: true,
          personal: false,
        },
      ],
      canCreate: false,
      nextCursor: null,
    });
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
  if (path === `${ORGANIZATION}/conversations` && method === "GET")
    return Response.json({ conversations: [], nextCursor: null });
  return (
    answerBotsList(url.href, init, { visible: BOTS }) ??
    answerBotAttention(url.href, init, { bots: [] })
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
  const answered =
    answerInbox(world, method, url) ?? answerFrame(world, method, url, init);
  if (answered) return answered;
  log.unanswered.push(`${method} ${url.pathname}`);
  return problem(404, "NOT_FOUND");
}
