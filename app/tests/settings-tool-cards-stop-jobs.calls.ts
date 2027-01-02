import { ranResult } from "./settings-tool-cards-admin.calls";

/**
 * `stop_jobs`'s calls ("stop everything"), as the server answers them: the set the approval card
 * asks about (the tool's preview), the set once allowed (the tool's structured output, as the server
 * writes it for the model), and one refused in the server's own sentence. Shared by the card's test
 * and the test that holds every card to OpenBot's notes.
 */

/** The Bot the jobs were handed out by, as the person's Bots list names it. */
export const LEAD = {
  id: "bot-lead",
  name: "Launch Lead",
  avatarSeed: "bot-lead",
};

export const JOBS = [
  { taskId: "task-signup", title: "Review the signup flow" },
  { taskId: "task-billing", title: "Check the billing emails" },
  { taskId: "task-notes", title: "Write up the launch notes" },
] as const;

export type JobKey = (typeof JOBS)[number]["taskId"];

/** Each job's subthread. */
export const subthreadOf = (taskId: string) => `c-${taskId}`;

/** What the approval card is handed: the server's preview of the set (`target.change`). */
export const STOP_PREVIEW = {
  before: {
    "task-signup": "at_work",
    "task-billing": "waiting_for_you",
    "task-notes": "accepted",
  },
  after: {
    "task-signup": "stopped",
    "task-billing": "stopped",
    "task-notes": "stopped",
  },
  pins: { tasks: ["task-billing", "task-notes", "task-signup"] },
  summary:
    "Stop 3 jobs in this conversation. Work they already finished stays done",
  count: 3,
  changes: [
    { label: JOBS[0].title, before: "Working", after: "Stopped" },
    { label: JOBS[1].title, before: "Waiting for you", after: "Stopped" },
    { label: JOBS[2].title, before: "Queued", after: "Stopped" },
  ],
};

/** The call's arguments: the set, by the jobs' taskIds. */
export const STOP_ARGS = { tasks: JOBS.map((job) => job.taskId) };

/**
 * The set once allowed: two stopped, and the launch notes finished before the stop reached them.
 */
export const STOP_OUTPUT = {
  jobs: [
    {
      taskId: JOBS[0].taskId,
      title: JOBS[0].title,
      conversationId: subthreadOf(JOBS[0].taskId),
      state: "stopped",
      outcome: "stopped",
    },
    {
      taskId: JOBS[1].taskId,
      title: JOBS[1].title,
      conversationId: subthreadOf(JOBS[1].taskId),
      state: "stopped",
      outcome: "stopped",
    },
    {
      taskId: JOBS[2].taskId,
      title: JOBS[2].title,
      conversationId: subthreadOf(JOBS[2].taskId),
      state: "succeeded",
      outcome: "already_over",
    },
  ],
  before: STOP_PREVIEW.before,
  after: {
    "task-signup": "stopped",
    "task-billing": "stopped",
    "task-notes": "succeeded",
  },
  pins: STOP_PREVIEW.pins,
  summary:
    "Stopped 2 jobs in this conversation. Work they already finished stays done",
  changes: [
    { label: JOBS[0].title, before: "Working", after: "Stopped" },
    { label: JOBS[1].title, before: "Waiting for you", after: "Stopped" },
    { label: JOBS[2].title, before: "Queued", after: "Done" },
  ],
};

/** The server's own sentence when none of the jobs named is still running. */
export const NONE_RUNNING =
  "Nothing was stopped: none of those jobs is still running.";

/** A real refusal, in the server's own sentence: the Bot asked where no jobs are handed out. */
export const NOT_THIS_CONVERSATIONS =
  "This isn't a conversation that hands out jobs, so there is nothing to stop.";

export type StopJobsCall = {
  id: string;
  tool: "stop_jobs";
  args: Record<string, unknown>;
  state: "done" | "unchanged" | "refused";
  result: string;
};

export const STOP_JOBS_CALLS: StopJobsCall[] = [
  {
    id: "call-stop-jobs-done",
    tool: "stop_jobs",
    args: STOP_ARGS,
    state: "done",
    result: ranResult(STOP_OUTPUT),
  },
  {
    id: "call-stop-jobs-refused",
    tool: "stop_jobs",
    args: STOP_ARGS,
    state: "refused",
    result: `Refused. ${NOT_THIS_CONVERSATIONS}`,
  },
  /*
   * Every job named had already ended: nothing needed doing, and the server says so behind both
   * markers (the refusal's, then "Nothing to change."). On staging this read under a red "Not changed".
   */
  {
    id: "call-stop-jobs-unchanged",
    tool: "stop_jobs",
    args: STOP_ARGS,
    state: "unchanged",
    result: `Refused. Nothing to change. ${NONE_RUNNING}`,
  },
];
