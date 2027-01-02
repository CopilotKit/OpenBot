/**
 * A Bot's work that waits on the person, as the server answers for it: the open question, the task
 * and its subthread. Shared by work-item-menu.test.tsx (happy-dom) and work-item.test.tsx (a real
 * browser, through work-item.fixture.tsx), so both draw the same work.
 */
export const BOT = "ledger";
export const MAIN = "main-ledger";
export const SUBTHREAD = "sub-doors";
export const TASK = "task-doors";
export const TITLE = "Check tonight's doors time";
export const QUESTION = "Which day should I check the doors time for?";

/** The open question the task asks, as `GET /people/me/requests` lists it. */
export const apiRequest = (later: { at: string } | null = null) => ({
  id: "q-doors",
  version: 1,
  kind: "question",
  state: "open",
  botId: BOT,
  askingBotId: BOT,
  conversationId: SUBTHREAD,
  askedFor: "riley",
  canAnswer: true,
  answeredIn: "here",
  subject: QUESTION,
  message: null,
  raisedAt: "2026-12-31T10:00:00.000Z",
  updatedAt: "2026-12-31T10:00:00.000Z",
  expiresAt: null,
  interruptId: null,
  toolCallId: null,
  responseSchema: null,
  source: { kind: "question", id: "q-doors" },
  job: {
    taskId: TASK,
    runId: null,
    title: TITLE,
    state: "waiting",
    canStop: true,
  },
  later,
  receipt: null,
});

/** The subthread the task works in, driven by its Bot, at the run the client reads. */
export const apiSubthread = (run = 6) => ({
  id: SUBTHREAD,
  name: TITLE,
  agentIds: [BOT],
  botIds: [BOT],
  threadId: `thread-${SUBTHREAD}`,
  active: true,
  lastMessageAt: null,
  originConversationId: MAIN,
  driver: "bot",
  tookOver: false,
  run,
});

/** The task, waiting on the person; or stopped; or working, asking nothing. */
export const apiTask = (
  status: "needs_input" | "failed" | "working" = "needs_input",
) => ({
  id: TASK,
  botId: BOT,
  conversationId: SUBTHREAD,
  threadId: `thread-${SUBTHREAD}`,
  title: TITLE,
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originConversationId: MAIN,
  agent: null,
  status,
  failure: status === "failed" ? "you stopped it" : null,
  failedAt: null,
  stoppedAt: status === "failed" ? "2026-12-31T10:05:00.000Z" : null,
  workingSince: null,
  tryingAgainAt: null,
  lastActivityAt: "2026-12-31T10:00:00.000Z",
  next: `Waiting for your answer: ${QUESTION}`,
  resolvedAt: null,
  createdAt: "2026-12-31T09:58:00.000Z",
  updatedAt: "2026-12-31T10:00:00.000Z",
});
