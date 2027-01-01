import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { Composer } from "@/components/channels/composer/composer";
import { conversationDraftKey } from "@/components/channels/composer/saved-draft";
import { InboxPage } from "@/components/inbox/inbox-page";
import { usePlanPanel } from "@/components/planning/openers";
import { PlanHeadingButtons } from "@/components/planning/plan-heading";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as InboxFileRoute } from "@/routes/_authed/_app/inbox";
import { OrganizationsServed } from "./organizations-served";

/**
 * A Bot's plan in the side panel, for planning-panel.test.tsx to bundle and load in a real browser:
 * the real frame (`RedesignFrame`) around a page whose buttons call the plan panel's openers, as the
 * conversation's heading does, against a stand-in server that answers each read as the API does
 * (`listTaskListEntries`, `listQuestions`, `listRoutines`, `listGoals`, the Bots) and keeps every
 * write it was sent in `window.sent`, so the test reads what a press asked the server for.
 */
const ORG = { id: "org_acme", slug: "acme", name: "Acme" };
const ORGANIZATIONS = new OrganizationsServed([{ ...ORG, role: "owner" }], {
  canCreate: true,
});
const BOT = { id: "growth", name: "Growth Analyst", avatarSeed: "growth-seed" };
const SALES = { id: "sales", name: "Sales", avatarSeed: "sales-seed" };
// Who is signed in, where, as the signed-in gate leaves them: a chat's unsent words are kept under both.
setCurrentOrganization(ORG.id);
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "dana",
  name: "Dana Fresh",
  email: "dana@example.com",
} as AuthenticatedUser);
const sent: string[] = [];
const unanswered: string[] = [];
Object.assign(window, { sent, unanswered });
declare global {
  interface Window {
    /** Set by the test: the server refuses the chat's next messages. */
    refuseSend?: boolean;
  }
}

/** The person's main chat with the Bot, as openMainConversation answers it. */
const MAIN_CHAT = {
  id: "main_growth",
  title: "Chat with Growth Analyst",
  botIds: [BOT.id],
  work: [],
  main: true,
  createdAt: new Date(Date.now() - 86_400_000).toISOString(),
  updatedAt: new Date(Date.now() - 3_600_000).toISOString(),
};

const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();
const ahead = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();

const holder = (bot: typeof BOT) => ({ ...bot, role: "holder" });

/** One entry of the Tasks list, as `listTaskListEntries` answers it. */
const entry = (over: Record<string, unknown> & { id: string }) => ({
  sourceId: over.id.slice(over.id.indexOf(":") + 1),
  state: "needs_you",
  speed: "today",
  rank: 1,
  detail: null,
  ask: "decision",
  bots: [holder(BOT)],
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

const ENTRIES = [
  entry({
    id: "task:task_report",
    kind: "task",
    title: "Weekly signup report",
    ask: "review",
    rank: 1,
    taskId: "task_report",
    conversationId: "conv_report",
    looksDone: {
      botId: BOT.id,
      note: "Signups rose 12% week over week. The pricing page drove most of the lift.",
      at: ago(12),
    },
    updatedAt: ago(12),
  }),
  entry({
    id: "question:q_budget",
    kind: "question",
    title: "Which budget should the campaign use?",
    ask: "question",
    rank: 2,
    conversationId: "conv_budget",
    updatedAt: ago(25),
  }),
  entry({
    id: "task:task_trials",
    kind: "task",
    title: "Trial conversion by cohort",
    state: "being_handled",
    ask: "information",
    rank: 3,
    taskId: "task_trials",
    conversationId: "conv_trials",
    waitingOn: "working",
    updatedAt: ago(3),
  }),
  entry({
    id: "task:task_done",
    kind: "task",
    title: "January growth targets",
    state: "done",
    ask: "information",
    rank: 4,
    taskId: "task_done",
    conversationId: "conv_done",
    doneAt: ago(180),
    updatedAt: ago(180),
  }),
  // Sales holds this one: it is not on the Growth Analyst's tab.
  entry({
    id: "task:task_sales",
    kind: "task",
    title: "Quarterly pipeline review",
    ask: "review",
    rank: 5,
    bots: [holder(SALES)],
    taskId: "task_sales",
    looksDone: { botId: SALES.id, note: null, at: ago(5) },
  }),
];

const QUESTIONS = [
  {
    id: "q_budget",
    botId: BOT.id,
    conversationBotId: BOT.id,
    threadId: "thr_budget",
    channelId: "conv_budget",
    question: "Which budget should the campaign use?",
    createdAt: ago(25),
  },
];

const routine = (over: Record<string, unknown> & { id: string }) => ({
  botId: BOT.id,
  schedule: "Every weekday at 8:30 AM",
  cron: "30 8 * * 1-5",
  timezone: "America/Los_Angeles",
  instruction: "Check organic traffic and flag any page that fell by a fifth.",
  title: null,
  conversation: {
    id: `conv_${over.id}`,
    name: BOT.name,
    title: "Organic traffic check",
    gone: false,
    started: true,
  },
  enabled: true,
  nextRunAt: ahead(600),
  lastRun: { status: "succeeded", at: ago(1440) },
  goalId: null,
  createdAt: ago(20_000),
  ...over,
});

const ROUTINES = [
  routine({
    id: "rt_funnel",
    title: "Weekly funnel report",
    schedule: "Every Monday at 9:00 AM",
    instruction:
      "Compare the signup funnel with last week and flag the biggest drop.",
    lastRun: { status: null, at: ago(4) },
  }),
  routine({ id: "rt_organic", title: "Organic traffic check" }),
  routine({
    id: "rt_signups",
    schedule: "Every Monday at 9:00 AM",
    goalId: "goal_signups",
    instruction: "Work toward the goal.",
  }),
  routine({
    id: "rt_pipeline",
    botId: SALES.id,
    title: "Quarterly pipeline review",
    schedule: "Every Friday at 10:00 AM",
  }),
];

const GOALS = [
  {
    id: "goal_signups",
    botId: BOT.id,
    conversationId: "conv_goal",
    threadId: "thr_goal",
    title: "Reach 5,000 monthly signups",
    instruction: "Grow monthly signups to 5,000.",
    successCriteria: "5,000 signups in a calendar month.",
    status: "active",
    progress: "Up 12% on last month",
    // As a newer server sends it beside the Bot's words (an older one leaves it out).
    measure: { current: 4400, target: 5000, unit: "signups" },
    lastResult: null,
    running: false,
    subscriptions: [],
    recurring: false,
    endsWhenMet: true,
    createdAt: ago(30_000),
    updatedAt: ago(60),
    completedAt: null,
  },
  {
    // As an older server sends a goal: no `measure`, only the Bot's words.
    id: "goal_posts",
    botId: BOT.id,
    conversationId: "conv_goal_posts",
    threadId: "thr_goal_posts",
    title: "Publish four launch posts",
    instruction: "Draft and publish four posts for the launch.",
    successCriteria: "Four posts published.",
    status: "active",
    progress: "Two of four posts drafted",
    lastResult: null,
    running: false,
    subscriptions: [],
    recurring: false,
    endsWhenMet: true,
    createdAt: ago(20_000),
    updatedAt: ago(120),
    completedAt: null,
  },
  {
    // Started by a trigger alone: no schedule, no app event.
    id: "goal_desk",
    botId: BOT.id,
    conversationId: "conv_goal_desk",
    threadId: "thr_goal_desk",
    title: "Clear the deal desk queue",
    instruction: "Work the deal desk queue down whenever a request comes in.",
    successCriteria: "",
    status: "active",
    progress: "",
    lastResult: null,
    running: false,
    subscriptions: [],
    recurring: true,
    endsWhenMet: false,
    createdAt: ago(10_000),
    updatedAt: ago(180),
    completedAt: null,
  },
];

/** Each goal's triggers, as `listGoalTriggers` answers them: only the deal desk has one. */
const TRIGGERS: Record<string, unknown[]> = {
  goal_desk: [
    {
      id: "trg_webhook",
      goalId: "goal_desk",
      kind: "webhook",
      config: { kind: "webhook", filter: { eventTypes: ["deal.updated"] } },
      hasSecret: true,
      enabled: true,
      path: "/api/events/triggers/trg_webhook",
      url: "https://openbot.acme.example/api/events/triggers/trg_webhook",
      address: null,
      createdAt: ago(9_000),
      updatedAt: ago(9_000),
    },
  ],
};

/** The signups goal's runs, newest first, as `listGoalRuns` answers them. */
const GOAL_RUNS = [
  {
    id: "grun_failed",
    status: "failed",
    replyText: null,
    error: "The analytics connector needs signing in again.",
    stopReason: null,
    waiting: null,
    startedAt: ago(60),
    finishedAt: ago(58),
    createdAt: ago(60),
  },
  {
    id: "grun_done",
    status: "succeeded",
    replyText: "Signups are at 4,400 this month.",
    error: null,
    stopReason: null,
    waiting: null,
    startedAt: ago(10_080),
    finishedAt: ago(10_075),
    createdAt: ago(10_080),
  },
];

/** What a write's body said, as the server reads it. */
function bodyOf(init?: RequestInit): Record<string, unknown> {
  return typeof init?.body === "string" ? JSON.parse(init.body) : {};
}

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ status, code, title: code }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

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
  if (method !== "GET") {
    const body = typeof init?.body === "string" ? init.body : "";
    sent.push(`${method} ${path.replace(org, "")} ${body}`.trim());
  }
  if (path === "/api/v2/organizations/default/deployment")
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      redesign: true,
      personalOrder: true,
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
  // listBots: the person's Bots, and none hidden.
  if (method === "GET" && path === `${org}/bots`)
    return Response.json({
      bots:
        url.searchParams.get("hidden") === "true"
          ? []
          : [
              { ...BOT, mine: true, systemOwned: false },
              { ...SALES, mine: true, systemOwned: false },
            ],
      nextCursor: null,
    });
  if (method === "GET" && path === `${org}/bot-order`)
    return Response.json({ entries: [] });
  if (method === "GET" && path === `${org}/conversations`)
    return Response.json({ conversations: [], nextCursor: null });
  if (method === "GET" && path === `${org}/people/me/task-list`)
    return Response.json({
      entries: ENTRIES,
      counts: { needsYou: 3, beingHandled: 1, done: 1, now: 0 },
      nextCursor: null,
    });
  if (method === "GET" && path === `${org}/people/me/questions`)
    return Response.json({ questions: QUESTIONS, nextCursor: null });
  if (method === "GET" && path === `${org}/people/me/approvals`)
    return Response.json({ approvals: [], nextCursor: null });
  if (method === "GET" && path === `${org}/routines`)
    return Response.json({ routines: ROUTINES, nextCursor: null });
  if (method === "GET" && path === `${org}/goals`)
    return Response.json({ goals: GOALS, nextCursor: null });
  if (method === "GET" && /\/routines\/[^/]+\/runs$/.test(path))
    return Response.json({
      runs: [
        {
          id: "run_1",
          routineId: "rt_funnel",
          status: "running",
          source: "schedule",
          startedAt: ago(4),
          finishedAt: null,
          error: null,
        },
      ],
      nextCursor: null,
    });
  // listGoalRuns: the signups goal has run twice; the other goal not yet.
  const goalRuns = path.match(/\/goals\/([^/]+)\/runs$/);
  if (method === "GET" && goalRuns)
    return Response.json({
      runs: goalRuns[1] === "goal_signups" ? GOAL_RUNS : [],
      nextCursor: null,
    });
  // listGoalTriggers: the deal desk goal's trigger; the others have none.
  const goalTriggers = path.match(/\/goals\/([^/]+)\/triggers$/);
  if (method === "GET" && goalTriggers)
    return Response.json({
      triggers: TRIGGERS[goalTriggers[1]] ?? [],
      nextCursor: null,
    });
  // createConversation and updateConversation: the new conversation a new routine posts in.
  if (method === "POST" && path === `${org}/conversations`)
    return Response.json(
      {
        conversation: {
          ...MAIN_CHAT,
          id: "conv_made",
          title: "New conversation",
          main: false,
        },
      },
      { status: 201 },
    );
  if (method === "PATCH" && /\/conversations\/[^/]+$/.test(path))
    return Response.json({
      conversation: { ...MAIN_CHAT, id: "conv_made", main: false },
    });
  // createRoutine: kept, so the list read after it has it.
  if (method === "POST" && path === `${org}/routines`) {
    const asked = bodyOf(init);
    const made = routine({
      id: "rt_made",
      ...asked,
      title: (asked.title as string | undefined) ?? null,
      schedule: "Every day at 9:00 AM",
      conversation: {
        id: String(asked.conversationId),
        name: BOT.name,
        title: "New conversation",
        gone: false,
        started: true,
      },
    });
    ROUTINES.push(made);
    return Response.json({ routine: made }, { status: 201 });
  }
  // createGoal: kept, so the list read after it has it.
  if (method === "POST" && path === `${org}/goals`) {
    const made = {
      ...GOALS[0],
      measure: undefined,
      progress: "",
      ...bodyOf(init),
      id: "goal_made",
    } as (typeof GOALS)[number];
    GOALS.push(made);
    return Response.json({ goal: made }, { status: 201 });
  }
  // updateGoal: the goal as it stands after.
  const goalEdited = path.match(/\/goals\/([^/]+)$/);
  const goal = goalEdited && GOALS.find((one) => one.id === goalEdited[1]);
  if (goal && method === "PATCH") {
    Object.assign(goal, bodyOf(init));
    return Response.json({ goal });
  }
  // updateRoutine, pauseRoutine and resumeRoutine: the routine as it stands after.
  const edited = path.match(/\/routines\/([^/]+)(?:\/(pause|resume))?$/);
  const mine = edited && ROUTINES.find((one) => one.id === edited[1]);
  if (mine && method === "PATCH") {
    Object.assign(mine, bodyOf(init));
    return Response.json({ routine: mine });
  }
  if (mine && method === "POST" && edited?.[2]) {
    mine.enabled = edited[2] === "resume";
    return Response.json({ enabled: mine.enabled });
  }
  // A task's answers: the task as it stands after.
  const task = path.match(/\/tasks\/([^/]+)\/(resolve|keep-open|stop|retry)$/);
  if (task && method === "POST")
    return Response.json({
      task: {
        id: task[1],
        botId: BOT.id,
        conversationId: `conv_${task[1]}`,
        threadId: null,
        title: "Weekly signup report",
        why: null,
        origin: "person",
        suggestionId: null,
        sourceApp: null,
        sourceLink: null,
        originConversationId: null,
        status: task[2] === "resolve" ? "resolved" : "working",
        failure: null,
        failedAt: null,
        next: null,
        resolvedAt: task[2] === "resolve" ? ago(0) : null,
        createdAt: ago(600),
        updatedAt: ago(0),
      },
    });
  if (/\/people\/me\/questions\/[^/]+/.test(path) && method === "POST")
    return Response.json({ id: "q_budget", status: "answered" });
  // openMainConversation: the person's one chat with the Bot, already there.
  if (method === "POST" && path === `${org}/bots/${BOT.id}/main-conversation`)
    return Response.json({ conversation: MAIN_CHAT, created: false });
  // The chat's message, as the box sends it; refused while the test says so.
  if (
    method === "POST" &&
    path === `${org}/conversations/${MAIN_CHAT.id}/messages`
  )
    return window.refuseSend
      ? problem(409, "CONVERSATION_BUSY")
      : Response.json({ id: "msg_1" });
  unanswered.push(`${method} ${path}`);
  return problem(404, "NOT_FOUND");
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

/** The conversation's heading, as far as the plan panel goes: its Tasks, Routines and Goals. */
function Page() {
  const plan = usePlanPanel();
  const bot = { id: BOT.id, name: BOT.name };
  return (
    <main className="p-16">
      <button
        id="open-tasks"
        onClick={() => plan.openTasks(bot, { chat: "conv_home" })}
        type="button"
      >
        Tasks
      </button>
      <button
        id="open-routines"
        onClick={() => plan.openRoutines(bot, { chat: "conv_home" })}
        type="button"
      >
        Routines
      </button>
      <button
        id="open-goals"
        onClick={() => plan.openGoals(bot, { chat: "conv_home" })}
        type="button"
      >
        Goals
      </button>
      <button
        id="open-all"
        onClick={() => plan.openAllRoutines({ chat: "conv_home" })}
        type="button"
      >
        All routines
      </button>
      {/* The heading's own buttons, as a Bot's chat draws them. */}
      <PlanHeadingButtons bot={bot} chat="conv_home" />
    </main>
  );
}

/**
 * The Bot's chat, as far as Give a task goes: the real message box, whose own Send takes the words
 * waiting for it as it opens, and sends them as the chat's message.
 */
function Chat() {
  const { channelId } = chatRoute.useParams();
  const plan = usePlanPanel();
  return (
    <main className="p-16">
      {/* The heading's Tasks, as far as this chat goes. */}
      <button
        id="chat-tasks"
        onClick={() =>
          plan.openTasks({ id: BOT.id, name: BOT.name }, { chat: channelId })
        }
        type="button"
      >
        Tasks
      </button>
      <Composer
        channelId={channelId}
        compact
        draftKey={conversationDraftKey(channelId)}
        onSubmit={async (draft) => {
          const response = await fetch(
            `/api/v2/organizations/${ORG.id}/conversations/${channelId}/messages`,
            { method: "POST", body: JSON.stringify({ text: draft.text }) },
          );
          if (!response.ok) throw new Error("The message wasn't sent.");
        }}
      />
    </main>
  );
}

/** Inbox, as its route draws it: its own address handling (`validateSearch`, what it keeps). */
function Inbox() {
  const { tab } = inboxRoute.useSearch();
  return <InboxPage tab={tab ?? "review"} />;
}

const frameRoot = createRootRoute({ component: RedesignFrame });
const chatRoute = createRoute({
  getParentRoute: () => frameRoot,
  path: "/channel/$channelId",
  component: Chat,
});
const inboxRoute = createRoute({
  getParentRoute: () => frameRoot,
  path: "/inbox",
  validateSearch: InboxFileRoute.options.validateSearch,
  search: InboxFileRoute.options.search,
  component: Inbox,
});
const frameRouter = createRouter({
  routeTree: frameRoot.addChildren([
    createRoute({
      getParentRoute: () => frameRoot,
      path: "/",
      component: Page,
    }),
    chatRoute,
    inboxRoute,
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={frameRouter as never} />
    </QueryClientProvider>,
  );
