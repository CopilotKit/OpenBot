/** The helper's task, shared by helper-thread-sent-from's fixture and its test. */
export const HELPER_TASK = "task-doors";
export const HELPER_TITLE = "Check tonight's doors time";
export const HELPER_ANSWER =
  "Doors open at 7:30 pm. The venue's page and its box office agree.";
/** The Bot that handed the work out, and does it. */
export const HELPER_BOT = {
  id: "general-assistant",
  name: "General Assistant",
};
/** The conversation with the person that asked for it. */
export const ASKED_IN = "c-main";
const NOW = "2027-01-02T09:00:00.000Z";

/**
 * The task as the API answers a read of it, the way the server serves a helper: the Bot's own task,
 * and `agent` the one of its agents that runs it, here its built-in one, named OpenBot.
 */
export const helperTask = {
  id: HELPER_TASK,
  botId: HELPER_BOT.id,
  conversationId: "c-doors",
  threadId: "t-doors",
  title: HELPER_TITLE,
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originConversationId: ASKED_IN,
  agent: { id: "bag_builtin", name: "OpenBot" },
  status: "ready_for_review",
  stopReason: null,
  failure: null,
  failedAt: null,
  stoppedAt: null,
  workingSince: null,
  tryingAgainAt: null,
  lastActivityAt: NOW,
  next: null,
  resolvedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
};
