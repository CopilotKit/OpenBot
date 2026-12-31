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
  | "requests-read"
  | "requests-later"
  | "requests-back";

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

/* The requests a Bot waits on, as the decision dock shows them: read, put off, brought back. */

const SEND = "Send the renewal quote to Dana";
const DRAFTS = "Include drafts in the summary?";

/** A request as `manage_tasks_list` reads it out. */
export const request = (
  id: string,
  kind: string,
  subject: string,
  later: string | null = null,
) => ({
  id,
  version: 1,
  kind,
  botId: WRITER.id,
  conversationId: `channel-${id}`,
  subject,
  message: "",
  raisedAt: "2026-12-31T09:00:00.000Z",
  later,
});

const LATER_AT = "2026-12-31T10:00:00.000Z";

const PUT_OFF: TasksChange = {
  before: { later: null },
  after: { later: LATER_AT },
  summary: `Put off until later: ${DRAFTS}`,
  changes: [{ label: DRAFTS, before: "Waiting", after: "Later" }],
};
const BROUGHT_BACK: TasksChange = {
  before: { later: LATER_AT },
  after: { later: null },
  summary: `Brought back: ${DRAFTS}`,
  changes: [{ label: DRAFTS, before: "Later", after: "Waiting" }],
};

TASKS_CALLS.push(
  ran({
    id: "call-requests-read",
    scene: "requests-read",
    ask: "What are my Bots waiting on me for?",
    tool: "manage_tasks_list",
    args: { action: "read_requests" },
    output: {
      requests: [
        request("r-send", "approval", SEND),
        request("r-drafts", "question", DRAFTS, LATER_AT),
      ],
      later: 1,
    },
  }),
  waiting({
    id: "call-requests-later-waiting",
    scene: "requests-later",
    ask: "I'll decide about the drafts later.",
    tool: "manage_tasks_list",
    args: { action: "put_off_request", requestId: "r-drafts", version: 1 },
    change: PUT_OFF,
  }),
  ran({
    id: "call-requests-later-done",
    scene: "requests-later",
    ask: "Allowed.",
    tool: "manage_tasks_list",
    args: { action: "put_off_request", requestId: "r-drafts", version: 1 },
    change: PUT_OFF,
    output: { request: request("r-drafts", "question", DRAFTS, LATER_AT) },
  }),
  ran({
    id: "call-requests-back-done",
    scene: "requests-back",
    ask: "Bring the drafts question back.",
    tool: "manage_tasks_list",
    args: { action: "bring_back_request", requestId: "r-drafts" },
    change: BROUGHT_BACK,
    output: { request: request("r-drafts", "question", DRAFTS) },
  }),
);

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
