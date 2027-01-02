import type { Message } from "@ag-ui/core";
import {
  DELEGATE_TOOL,
  FOLLOW_UP_TOOL,
  shapedReportOnce,
  taskReportMessageId,
} from "@openbot/shared/orchestration";

/**
 * A Bot's main chat in which it handed out four jobs, as job-reports.test.tsx and
 * job-reports-browser.test.tsx draw it: one that succeeded, one that failed, one the person stopped
 * (its Stop's receipt, then its outcome), and one that came back in part.
 */
export const AT = "2027-01-01T10:00:00.000Z";
export const MAIN = "c-main";

export type Job = {
  id: string;
  title: string;
  thread: string;
  status: "ready_for_review" | "failed";
  stopped?: boolean;
};
export const DONE: Job = {
  id: "task-done",
  title: "Signup review",
  thread: "c-done",
  status: "ready_for_review",
};
export const FAILED: Job = {
  id: "task-failed",
  title: "Billing review",
  thread: "c-failed",
  status: "failed",
};
export const STOPPED: Job = {
  id: "task-stopped",
  title: "Weekly digest",
  thread: "c-stopped",
  status: "failed",
  stopped: true,
};
export const PARTIAL: Job = {
  id: "task-partial",
  title: "Inbox cleanup",
  thread: "c-partial",
  status: "ready_for_review",
};
export const JOBS = [DONE, FAILED, STOPPED, PARTIAL];

/** A task as the API answers a read of it. */
export function apiTask(job: Job) {
  return {
    id: job.id,
    botId: "growth-analyst",
    conversationId: job.thread,
    threadId: `t-${job.id}`,
    title: job.title,
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originConversationId: MAIN,
    agent: null,
    status: job.status,
    stopReason: null,
    failure: job.status === "failed" ? "It couldn't finish." : null,
    failedAt: job.status === "failed" ? AT : null,
    stoppedAt: job.stopped ? AT : null,
    workingSince: null,
    tryingAgainAt: null,
    lastActivityAt: AT,
    next: null,
    resolvedAt: null,
    createdAt: AT,
    updatedAt: AT,
  };
}

/** The person's ask, and the Bot's acknowledgement handing the job out. */
export function handedOut(job: Job, asked: string): Message[] {
  return [
    { id: `u-${job.id}`, role: "user", content: asked },
    {
      id: `a-${job.id}`,
      role: "assistant",
      content: "I'll get that started and report back here.",
      toolCalls: [
        {
          id: `call-${job.id}`,
          type: "function",
          function: {
            name: DELEGATE_TOOL,
            arguments: JSON.stringify({ title: job.title, brief: job.title }),
          },
        },
      ],
    },
    {
      id: `r-${job.id}`,
      role: "tool",
      toolCallId: `call-${job.id}`,
      content: JSON.stringify({
        taskId: job.id,
        channelId: job.thread,
        title: job.title,
      }),
    },
  ];
}

export const RECEIVED_ID = taskReportMessageId(
  "failed",
  STOPPED.id,
  shapedReportOnce("stop-received", "s1"),
);
export const OUTCOME_ID = taskReportMessageId(
  "failed",
  STOPPED.id,
  shapedReportOnce("stop", "s1"),
);
export const OUTCOME_WORDS =
  "I asked the remote agent to stop. I cannot tell yet whether it stopped.";
export const CORRECTED_WORDS =
  "I stopped the job. The digest went to Slack before Stop. Nothing else went out.";

/** What a Stop's receipt says, at once. */
export const RECEIVED_WORDS =
  "I got your Stop. No new steps will start. I'm checking what already happened.";

/** A job the person took over: the API answers it held (`heldTask`). */
export const HELD: Job = {
  id: "task-held",
  title: "Pricing page draft",
  thread: "c-held",
  status: "ready_for_review",
};

/** The held job as the API answers a read of it: at work for older apps, held by the person. */
export function heldTask() {
  return {
    ...apiTask(HELD),
    status: "working",
    jobState: "held",
    heldSteps: ["ls"],
  };
}

/** What the take over's word says in the main chat. */
export const HELD_WORDS =
  "You took over. I've paused, and I'll carry on from here when you hand it back.";

/**
 * More for a job that had already finished: the Bot passed it on with no words of its own. Its row
 * goes, as the finished job's link does, and its notes say nothing, so the call's row draws nothing
 * in a shape other than an empty card (the row's wrapper holds the notes' empty box).
 */
export function passedOnAfterDone(): Message[] {
  return [
    { id: "u-more-done", role: "user", content: "Add the flaky test too." },
    {
      id: "a-more-done",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "call-more-done",
          type: "function",
          function: {
            name: FOLLOW_UP_TOOL,
            arguments: JSON.stringify({
              task: DONE.id,
              message: "Add the flaky test too.",
            }),
          },
        },
      ],
    },
    {
      id: "r-more-done",
      role: "tool",
      toolCallId: "call-more-done",
      content: JSON.stringify({
        taskId: DONE.id,
        channelId: DONE.thread,
        title: DONE.title,
      }),
    },
  ];
}

/**
 * The main chat with its four jobs (`history`), two of them finished (their links gone), more passed
 * on to a finished one (`passedOnAfterDone`), then a job the person took over, and its word.
 */
export function heldHistory(): Message[] {
  return [
    ...history(),
    ...passedOnAfterDone(),
    ...handedOut(HELD, "Draft the pricing page."),
    {
      id: taskReportMessageId(
        "failed",
        HELD.id,
        shapedReportOnce("held", "h1"),
      ),
      role: "assistant",
      content: HELD_WORDS,
    },
  ];
}

/** The main chat's history; with `outcome` null, as it reads between a Stop's receipt and its outcome. */
export function history(outcome: string | null = OUTCOME_WORDS): Message[] {
  return [
    ...handedOut(DONE, "Review the signup pull requests."),
    {
      id: taskReportMessageId("result", DONE.id, "run-1"),
      role: "assistant",
      content: "Two pull requests are ready to merge. One still fails a test.",
    },
    ...handedOut(FAILED, "Review the billing pull requests."),
    {
      id: taskReportMessageId("failed", FAILED.id, "run-1"),
      role: "assistant",
      content: "I couldn't reach GitHub, so the billing review didn't finish.",
    },
    ...handedOut(STOPPED, "Send the weekly digest."),
    { id: RECEIVED_ID, role: "assistant", content: RECEIVED_WORDS },
    ...(outcome === null
      ? []
      : [{ id: OUTCOME_ID, role: "assistant" as const, content: outcome }]),
    ...handedOut(PARTIAL, "Clean up my inbox."),
    {
      id: taskReportMessageId(
        "result",
        PARTIAL.id,
        shapedReportOnce("partial", "p1"),
      ),
      role: "assistant",
      content:
        "3 done, 2 on hold. I can't reach Gmail yet. Connect it below and I'll do the rest.",
    },
  ];
}
