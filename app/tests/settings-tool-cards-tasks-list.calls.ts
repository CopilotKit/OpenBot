import { ranResult } from "./settings-tool-cards-admin.calls";

/**
 * `manage_tasks_list`'s calls that settings-tool-cards-tasks-list.fixture.tsx draws in a
 * conversation, with what the server answers for each: the list read, a stop, a try again and a
 * reopen each waiting on the person (an approval whose target carries the tool's preview) and then
 * made (the tool's structured output, as the server writes it for the model), and one refused (the
 * refusal marker and the route's sentence). Shared by the page and the tests that serve its
 * approvals, so they say the same thing.
 */

export type TasksScene =
  | "tasks-read"
  | "tasks-stop"
  | "tasks-retry"
  | "tasks-reopen"
  | InboxScene;

/** Inbox's jobs, asked of a Bot: each drawn where the new design is on. */
export type InboxScene =
  | "inbox-dismiss"
  | "inbox-restore"
  | "inbox-later"
  | "inbox-bring-back"
  | "inbox-requests"
  | "inbox-history"
  | "inbox-open";

/** The reads, whose cards list things rather than drawing one thing as it stands after a change. */
const LISTS = new Set(["read", "read_requests", "read_history"]);

/** Whether a call's card ends with one task, entry or request as it stands (`[data-*-now]`). */
export const drawsWhereItStands = (call: TasksCall) =>
  call.state === "done" && !LISTS.has(String(call.args.action));

export type TasksChange = {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  summary: string;
  changes: { label: string; before: string | null; after: string | null }[];
};

export type TasksCall = {
  id: string;
  scene: TasksScene;
  ask: string;
  tool: "manage_tasks_list";
  args: Record<string, unknown>;
  change?: TasksChange;
  output?: Record<string, unknown>;
  state: "waiting" | "done" | "refused" | "running";
  result?: string;
};

/** The Bot the tasks are with, as the person's Bots list names it. */
export const WRITER = {
  id: "bot-writer",
  name: "Writer",
  avatarSeed: "bot-writer",
};

const REPORT = "Draft the Q4 board report";
const VENUE = "Book a venue for the offsite in March";
const INVOICES = "Chase the three overdue Northwind invoices";

/** A task as the tool reads it out after Reopen, Try again or Stop. */
const task = (
  id: string,
  title: string,
  status: string,
  standing: string,
  failure: string | null = null,
) => ({
  id,
  title,
  status,
  standing,
  botId: WRITER.id,
  conversationId: `channel-${id}`,
  failure,
  canTryAgain: status === "failed",
});

const STOP: TasksChange = {
  before: { standing: "working" },
  after: { standing: "stopped" },
  summary: `Stop "${REPORT}". What it finished stays done`,
  changes: [{ label: REPORT, before: "Working", after: "Stopped" }],
};
const STOPPED: TasksChange = {
  ...STOP,
  summary: `Stopped "${REPORT}". What it finished stays done`,
};

const RETRY: TasksChange = {
  before: { standing: "couldnt_finish" },
  after: { standing: "working" },
  summary: `Try "${VENUE}" again`,
  changes: [{ label: VENUE, before: "Couldn't finish", after: "Working" }],
};
const RETRIED: TasksChange = { ...RETRY, summary: `Trying "${VENUE}" again` };

const REOPEN: TasksChange = {
  before: { standing: "done" },
  after: { standing: "open" },
  summary: `Reopen "${INVOICES}"`,
  changes: [{ label: INVOICES, before: "Done", after: "Open" }],
};
const REOPENED: TasksChange = { ...REOPEN, summary: `Reopened "${INVOICES}"` };

/** The route's own sentence for a stop on a task that isn't running. */
export const NOT_RUNNING_REFUSAL =
  "Only a task that is working or waiting on you can be stopped.";

const ran = (call: Omit<TasksCall, "state" | "result">): TasksCall => ({
  ...call,
  state: "done",
  result: ranResult({ ...call.output, ...(call.change ?? {}) }),
});
const waiting = (call: Omit<TasksCall, "state" | "result">): TasksCall => ({
  ...call,
  state: "waiting",
});
const refused = (
  call: Omit<TasksCall, "state" | "result">,
  reason: string,
): TasksCall => ({ ...call, state: "refused", result: `Refused. ${reason}` });

const entry = (
  id: string,
  title: string,
  state: string,
  ask: string,
  kind = "task",
  speed = "today",
) => ({
  id: `${kind}:${id}`,
  kind,
  sourceId: id,
  state,
  speed,
  rank: 0,
  title,
  ask,
  bots: [WRITER.name],
  taskId: kind === "task" ? id : null,
  looksDone: false,
});

export const TASKS_CALLS: TasksCall[] = [
  ran({
    id: "call-tasks-read",
    scene: "tasks-read",
    ask: "What's on my plate?",
    tool: "manage_tasks_list",
    args: { action: "read" },
    output: {
      entries: [
        entry("t-venue", VENUE, "needs_you", "retry", "task", "now"),
        entry(
          "a-send",
          "Send the renewal quote to Dana",
          "needs_you",
          "approval",
          "approval",
        ),
        entry("t-report", REPORT, "being_handled", "working"),
        entry("t-invoices", INVOICES, "done", "working"),
      ],
      counts: { needsYou: 2, beingHandled: 1, done: 1, now: 1 },
    },
  }),

  // Stop: waiting on the person, made, then a second stop refused in the route's words.
  waiting({
    id: "call-tasks-stop-waiting",
    scene: "tasks-stop",
    ask: "Stop the board report, I'll write it myself.",
    tool: "manage_tasks_list",
    args: { action: "stop", taskId: "t-report" },
    change: STOP,
  }),
  ran({
    id: "call-tasks-stop-done",
    scene: "tasks-stop",
    ask: "Yes, stop it.",
    tool: "manage_tasks_list",
    args: { action: "stop", taskId: "t-report" },
    change: STOPPED,
    output: { task: task("t-report", REPORT, "failed", "stopped") },
  }),
  refused(
    {
      id: "call-tasks-stop-refused",
      scene: "tasks-stop",
      ask: "Stop it again.",
      tool: "manage_tasks_list",
      args: { action: "stop", taskId: "t-report" },
    },
    NOT_RUNNING_REFUSAL,
  ),

  // Try again: waiting on the person, then made.
  waiting({
    id: "call-tasks-retry-waiting",
    scene: "tasks-retry",
    ask: "Try the venue booking again.",
    tool: "manage_tasks_list",
    args: { action: "retry", taskId: "t-venue" },
    change: RETRY,
  }),
  ran({
    id: "call-tasks-retry-done",
    scene: "tasks-retry",
    ask: "Allowed.",
    tool: "manage_tasks_list",
    args: { action: "retry", taskId: "t-venue" },
    change: RETRIED,
    output: { task: task("t-venue", VENUE, "working", "working") },
  }),

  // Reopen: waiting on the person, then made.
  waiting({
    id: "call-tasks-reopen-waiting",
    scene: "tasks-reopen",
    ask: "The invoices aren't done, one is still unpaid. Reopen it.",
    tool: "manage_tasks_list",
    args: { action: "reopen", taskId: "t-invoices" },
    change: REOPEN,
  }),
  ran({
    id: "call-tasks-reopen-done",
    scene: "tasks-reopen",
    ask: "Allowed.",
    tool: "manage_tasks_list",
    args: { action: "reopen", taskId: "t-invoices" },
    change: REOPENED,
    output: {
      task: task("t-invoices", INVOICES, "ready_for_review", "open"),
    },
  }),
];

/* ------------------------------------------------------------------------------------------------
 * Inbox's jobs. The shapes are the server's: `restore` as the Tasks list's restore answers it,
 * `put_off_request` / `bring_back_request` / `read_requests` as the requests' Later answers them,
 * and `dismiss` and `read_history` as the Inbox's tool answers them (the server's tools/tasks-list.ts).
 * --------------------------------------------------------------------------------------------- */

const FINDING = "Westlake renewal is 3 weeks out and nobody has replied";
const REGION = "Which region should the new workspace live in?";
const SEND = "Send the renewal quote to Dana";

/** The person's business day the server counts in. */
export const TODAY = "2026-12-11";

const inboxEntry = (
  over: Partial<Record<string, unknown>> & { id: string; title: string },
) => ({
  kind: over.id.split(":")[0],
  sourceId: over.id.split(":")[1],
  state: "needs_you",
  speed: "today",
  rank: 1,
  ask: "decision",
  bots: [WRITER.name],
  taskId: null,
  looksDone: false,
  pausedRunId: null,
  feedback: null,
  conversationId: null,
  opens: null,
  later: false,
  closedAt: null,
  day: null,
  ...over,
});

/** As the server's dismiss says it (tools/tasks-list.ts): Needs you, then Dismissed. */
const DISMISS: TasksChange = {
  before: { state: "needs_you" },
  after: { state: "dismissed" },
  summary: `Dismiss "${FINDING}" from review`,
  changes: [{ label: FINDING, before: "Needs you", after: "Dismissed" }],
};

const request = (id: string, subject: string, later: boolean) => ({
  id,
  version: 3,
  kind: "question",
  botId: WRITER.id,
  conversationId: `channel-${id}`,
  subject,
  message: null,
  raisedAt: "2026-12-11T09:20:00.000Z",
  later,
});

export const INBOX_CALLS: TasksCall[] = [
  // Dismiss from review: waiting on the person, then made; the finding reads Dismissed.
  waiting({
    id: "call-inbox-dismiss-waiting",
    scene: "inbox-dismiss",
    ask: "Dismiss the Westlake finding, I've already called them.",
    tool: "manage_tasks_list",
    args: { action: "dismiss", entryId: "item:i-westlake" },
    change: DISMISS,
  }),
  ran({
    id: "call-inbox-dismiss-done",
    scene: "inbox-dismiss",
    ask: "Yes.",
    tool: "manage_tasks_list",
    args: { action: "dismiss", entryId: "item:i-westlake" },
    change: { ...DISMISS, summary: `Dismissed "${FINDING}" from review` },
    output: {
      entry: inboxEntry({
        id: "item:i-westlake",
        title: FINDING,
        state: "dismissed",
        closedAt: "2026-12-11T10:02:00.000Z",
        day: TODAY,
      }),
    },
  }),

  // Restore: back in For review, opening Inbox on its row.
  ran({
    id: "call-inbox-restore-done",
    scene: "inbox-restore",
    ask: "Actually, bring the Westlake finding back.",
    tool: "manage_tasks_list",
    args: { action: "restore", entryId: "item:i-westlake" },
    change: {
      before: { standing: "dismissed" },
      after: { standing: "listed", state: "needs_you" },
      summary: `Brought back "${FINDING}"`,
      changes: [{ label: FINDING, before: "Dismissed", after: "Needs you" }],
    },
    output: { entry: inboxEntry({ id: "item:i-westlake", title: FINDING }) },
  }),

  // Later: the server says only before and after; the card draws the row they make.
  ran({
    id: "call-inbox-later-done",
    scene: "inbox-later",
    ask: "Put the region question off until later.",
    tool: "manage_tasks_list",
    args: { action: "put_off_request", requestId: "rq-region", version: 3 },
    change: {
      before: { later: false },
      after: { later: true },
      summary: `Put off until later: ${REGION}`,
      changes: [],
    },
    output: { request: request("rq-region", REGION, true) },
  }),

  // Bring back from Later.
  ran({
    id: "call-inbox-bring-back-done",
    scene: "inbox-bring-back",
    ask: "Bring the region question back.",
    tool: "manage_tasks_list",
    args: { action: "bring_back_request", requestId: "rq-region" },
    change: {
      before: { later: true },
      after: { later: false },
      summary: `Brought back: ${REGION}`,
      changes: [],
    },
    output: { request: request("rq-region", REGION, false) },
  }),

  // What waits on the person: For review, then Later.
  ran({
    id: "call-inbox-requests",
    scene: "inbox-requests",
    ask: "What are my Bots waiting on me for?",
    tool: "manage_tasks_list",
    args: { action: "read_requests" },
    output: {
      requests: [
        { ...request("rq-send", SEND, false), kind: "approval" },
        request("rq-region", REGION, true),
      ],
      later: 1,
    },
  }),

  // What they dismissed, each with its day.
  ran({
    id: "call-inbox-history",
    scene: "inbox-history",
    ask: "What did I dismiss lately?",
    tool: "manage_tasks_list",
    args: { action: "read_history", view: "dismissed" },
    // As the server's read_history answers it (tools/tasks-list.ts): one page under `history`,
    // with the person's business day as `today`.
    output: {
      history: {
        view: "dismissed",
        entries: [
          inboxEntry({
            id: "item:i-westlake",
            title: FINDING,
            state: "dismissed",
            closedAt: "2026-12-11T10:02:00.000Z",
            day: TODAY,
          }),
          inboxEntry({
            id: "question:q-region",
            title: REGION,
            state: "dismissed",
            closedAt: "2026-12-10T16:40:00.000Z",
            day: "2026-12-10",
          }),
        ],
        nextCursor: null,
        today: TODAY,
      },
    },
  }),

  // Where an entry opens: its source, in its own app.
  ran({
    id: "call-inbox-open",
    scene: "inbox-open",
    ask: "Open the Westlake email.",
    tool: "manage_tasks_list",
    args: { action: "open", entryId: "item:i-westlake" },
    output: {
      entry: inboxEntry({
        id: "item:i-westlake",
        title: FINDING,
        opens: "https://mail.google.com/mail/u/0/#inbox/westlake",
      }),
    },
  }),
];

TASKS_CALLS.push(...INBOX_CALLS);

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function tasksWaitingRequests(): unknown[] {
  return TASKS_CALLS.filter((call) => call.state === "waiting").map((call) => ({
    id: `approval-${call.id}`,
    status: "pending",
    createdAt: "2026-12-11T10:00:00.000Z",
    action: {
      botId: WRITER.id,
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
        reason: "You asked to approve changes before they're made.",
        closed: false,
      },
    },
  }));
}
