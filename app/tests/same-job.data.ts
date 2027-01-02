/**
 * The Bots, tasks and requests same-job-browser.test.tsx draws: a Growth Analyst whose main chat has
 * a signup review and a billing review under way, handed to Engineering and Sales.
 */
export const CONVERSATION = "c-main";

export const LEAD = {
  id: "growth-analyst",
  name: "Growth Analyst",
  avatarSeed: "growth-analyst",
  finish: "red",
};
export const PARTNERS = [
  {
    id: "engineering",
    name: "Engineering",
    avatarSeed: "engineering",
    finish: "lilac",
  },
  { id: "sales", name: "Sales", avatarSeed: "sales", finish: "sky" },
];

export const TASK = {
  signup: {
    taskId: "task-signup",
    channelId: "c-signup",
    title: "Signup flow review",
  },
  billing: {
    taskId: "task-billing",
    channelId: "c-billing",
    title: "Billing page review",
  },
} as const;

export type Scene =
  | "ask"
  | "closed"
  | "started"
  | "followed"
  | "finished"
  | "correction";

const NOW = new Date().toISOString();

/** A task as the API answers a read of it: working, with Engineering or Sales. */
export function apiTask(taskId: string) {
  const known = Object.values(TASK).find((task) => task.taskId === taskId);
  const partner = taskId === TASK.billing.taskId ? PARTNERS[1] : PARTNERS[0];
  return {
    id: taskId,
    botId: LEAD.id,
    conversationId: known?.channelId ?? "c-today",
    threadId: `t-${taskId}`,
    title: known?.title ?? "Billing numbers, today",
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originConversationId: CONVERSATION,
    agent: { id: partner?.id, name: partner?.name },
    status: "working",
    stopReason: null,
    failure: null,
    failedAt: null,
    stoppedAt: null,
    workingSince: NOW,
    tryingAgainAt: null,
    lastActivityAt: NOW,
    next: null,
    resolvedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/** A request as the API lists it. */
export function apiRequest(
  id: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    version: 1,
    kind: "question",
    state: "open",
    botId: LEAD.id,
    askingBotId: LEAD.id,
    conversationId: CONVERSATION,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject: "Which review is this for?",
    message: null,
    options: [TASK.signup.title, TASK.billing.title],
    raisedAt: NOW,
    updatedAt: NOW,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id },
    job: null,
    later: null,
    receipt: null,
    ...over,
  };
}

const closedAs = (
  id: string,
  state: string,
  receipt: Record<string, unknown>,
  over: Record<string, unknown> = {},
) =>
  apiRequest(id, {
    state,
    version: 2,
    receipt: {
      closedAt: NOW,
      answeredBy: state === "answered" ? "sam" : null,
      via: null,
      version: state === "answered" ? 1 : null,
      reason: null,
      outcome: state === "answered" ? "done" : "unknown",
      message: null,
      ...receipt,
    },
    ...over,
  });

/** What the server holds for each scene, to begin with. */
export function startingRequests(): Record<string, unknown>[] {
  return [
    apiRequest("q-open"),
    closedAs("q-sent", "answered", {
      answer: { response: TASK.signup.title },
    }),
    closedAs(
      "q-stopped",
      "answered",
      { answer: { response: TASK.billing.title } },
      { subject: "Which review should I stop?" },
    ),
    closedAs("q-moved", "withdrawn", { reason: "moved_on" }),
    closedAs("q-cancelled", "withdrawn", { reason: "dismissed" }),
    apiRequest("a-send", {
      kind: "approval",
      subject: "Send the billing summary to Finance",
      message: "Sending something to other people asks you first.",
      options: [],
      allowedDecisions: ["allow_once", "deny"],
      source: { kind: "approval", id: "a-send" },
      job: {
        taskId: TASK.billing.taskId,
        runId: null,
        title: TASK.billing.title,
        state: "waiting",
        canStop: false,
      },
    }),
  ];
}
