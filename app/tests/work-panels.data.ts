/**
 * A Bot's work, as the server answers it, for the work panels' tests (work-panels.test.tsx in
 * happy-dom, work-panels-browser.test.ts in a real browser): its Tasks list entries, routines and goals,
 * each in the shape `listTaskListEntries`, `listRoutines` and `listGoals` answer, and a second Bot's,
 * which the first Bot's panels leave out.
 */
export const BOT = {
  id: "growth",
  name: "Growth Analyst",
  avatarSeed: "growth-seed",
};
export const SALES = { id: "sales", name: "Sales", avatarSeed: "sales-seed" };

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

export const ENTRIES = [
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
      note: "Signups rose 12% week over week.",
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
    id: "task:task_churn",
    kind: "task",
    title: "Churn reasons from exit surveys",
    state: "being_handled",
    ask: "information",
    rank: 4,
    taskId: "task_churn",
    conversationId: "conv_churn",
    waitingOn: "working",
    updatedAt: ago(8),
  }),
  // Done: never in the summary.
  entry({
    id: "task:task_done",
    kind: "task",
    title: "January growth targets",
    state: "done",
    ask: "information",
    rank: 5,
    taskId: "task_done",
    conversationId: "conv_done",
    doneAt: ago(180),
    updatedAt: ago(180),
  }),
  // Sales holds this one: it is not in the Growth Analyst's summary.
  entry({
    id: "task:task_sales",
    kind: "task",
    title: "Quarterly pipeline review",
    ask: "review",
    rank: 6,
    bots: [holder(SALES)],
    taskId: "task_sales",
    looksDone: { botId: SALES.id, note: null, at: ago(5) },
  }),
];

const routine = (over: Record<string, unknown> & { id: string }) => ({
  botId: BOT.id,
  schedule: "Every weekday at 8:30 AM",
  cron: "30 8 * * 1-5",
  timezone: "UTC",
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

export const ROUTINES = [
  routine({
    id: "rt_funnel",
    title: "Weekly funnel report",
    schedule: "Every Monday at 9:00 AM",
    cron: "0 9 * * 1",
  }),
  routine({ id: "rt_organic", title: "Organic traffic check" }),
  routine({
    id: "rt_digest",
    title: "Daily metrics digest",
    schedule: "Every day at 7:00 AM",
    cron: "0 7 * * *",
  }),
  routine({
    id: "rt_cohorts",
    title: "Cohort retention",
    schedule: "Every Friday at 4:00 PM",
    cron: "0 16 * * 5",
  }),
  // A goal's schedule: the goal's, not a row of Routines.
  routine({
    id: "rt_signups",
    schedule: "Every Monday at 9:00 AM",
    cron: "0 9 * * 1",
    goalId: "goal_signups",
    instruction: "Work toward the goal.",
  }),
  routine({
    id: "rt_pipeline",
    botId: SALES.id,
    title: "Quarterly pipeline review",
    schedule: "Every Friday at 10:00 AM",
  }),
  // A run of it waits on the person's approval, in a conversation of its own, and two of its times
  // were skipped since: its newest run is a skipped one, so only `waiting` says it waits.
  routine({
    id: "rt_expenses",
    botId: SALES.id,
    title: "Send the expense report",
    instruction: "Send the day's expense report to finance.",
    conversation: {
      id: "conv_expenses",
      name: "Sales",
      title: "Send the expense report",
      gone: false,
      started: true,
    },
    schedule: "Every day at 6:00 PM",
    cron: "0 18 * * *",
    lastRun: { status: "skipped", at: ago(60) },
    waiting: {
      runId: "run_expenses_asking",
      conversationId: "conv_expenses_asking",
      since: ago(2940),
      skippedRuns: 2,
    },
  }),
];

export const GOALS = [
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
    // No `measure`, only the Bot's words: a plain row, no bar.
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
];
