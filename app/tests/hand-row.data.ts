/**
 * The Bots and tasks hand-row.test.tsx draws: a Growth Analyst that handed one piece of work to Sales
 * (still working), one to Engineering (waiting on the person), and one more to Sales that finished
 * and reported back after the person had asked something else.
 */
export const LEAD = {
  id: "growth-analyst",
  name: "Growth Analyst",
  avatarSeed: "growth-analyst",
  finish: "red",
};
export const SALES = {
  id: "sales",
  name: "Sales",
  avatarSeed: "sales",
  finish: "sky",
};
export const ENGINEERING = {
  id: "engineering",
  name: "Engineering",
  avatarSeed: "engineering",
  finish: "lilac",
};

export const TASKS = ["working", "needs", "done"] as const;
export type TaskKey = (typeof TASKS)[number];

export const TITLES: Record<TaskKey, string> = {
  working: "Enterprise pipeline impact",
  needs: "Review open pull requests",
  done: "Renewals due this quarter",
};

const PARTNER: Record<TaskKey, { id: string; name: string }> = {
  working: SALES,
  needs: ENGINEERING,
  done: SALES,
};

export const ASKED: Record<TaskKey, string> = {
  working:
    "Work with Sales to see if the drop is affecting our enterprise pipeline.",
  needs: "Hey, work with Engineering to review open pull requests",
  done: "Ask Sales which renewals are due this quarter.",
};

export const NEEDS_WORDS =
  "Engineering needs to know: include draft pull requests, or only ready ones?";
export const DONE_WORDS =
  "Sales found four renewals due this quarter, the largest is Northwind at $84k.";

const NOW = new Date().toISOString();

/** What the review was handed out to achieve, as its success record says it. */
export const NEEDS_RESULT =
  "A review comment on each open pull request, ready to post";

/** The document the finished task made, in its own thread. */
export const MADE = {
  id: "artifact-renewals",
  title: "Renewals due this quarter",
  kind: "document",
  version: 2,
};

/** The finished task's thread's Files and links, as the API answers them: the one document. */
export const MADE_FILES = {
  items: [
    {
      id: "item-renewals",
      kind: "artifact",
      title: MADE.title,
      createdAt: NOW,
      messageId: "m-made",
      botId: "sales",
      artifact: { artifactId: MADE.id, kind: MADE.kind, title: MADE.title },
    },
  ],
  nextCursor: null,
};

/** The document's record, as the API answers a read of it. */
export const MADE_RECORD = {
  artifact: {
    id: MADE.id,
    title: MADE.title,
    kind: MADE.kind,
    visibility: "private",
    owner: { id: "person", name: "Riley" },
    source: { conversationId: "c-done", turnId: null, messageId: "m-made" },
    pinned: false,
    canEdit: true,
    canDelete: true,
    canShare: true,
    createdAt: NOW,
    updatedAt: NOW,
    currentVersion: MADE.version,
  },
};

/** A task as the API answers a read of it, or once stopped (`stopped`). */
export function apiTask(key: TaskKey, stopped = false) {
  const status = stopped
    ? "failed"
    : { working: "working", needs: "needs_input", done: "ready_for_review" }[
        key
      ];
  return {
    id: `task-${key}`,
    botId: LEAD.id,
    conversationId: `c-${key}`,
    threadId: `t-${key}`,
    title: TITLES[key],
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originConversationId: "c-main",
    agent: { id: PARTNER[key].id, name: PARTNER[key].name },
    status,
    stopReason: null,
    failure: stopped ? "you stopped it" : null,
    failedAt: stopped ? NOW : null,
    stoppedAt: stopped ? NOW : null,
    workingSince: status === "working" ? NOW : null,
    tryingAgainAt: null,
    lastActivityAt: NOW,
    next: key === "needs" && !stopped ? NEEDS_WORDS : null,
    /*
     * The job record a server that keeps one sends: the review that waits on the person is on its
     * second run (the person redirected it), and was handed out to draft only.
     */
    jobState: stopped
      ? "stopped"
      : { working: "at_work", needs: "waiting_for_you", done: "succeeded" }[
          key
        ],
    runNumber: key === "needs" ? 2 : 1,
    successRecord:
      key === "needs"
        ? {
            recordedAt: NOW,
            result: NEEDS_RESULT,
            source: "GitHub",
            limit: "draft_only",
          }
        : null,
    resolvedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}
