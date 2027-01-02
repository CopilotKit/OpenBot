import type {
  BotRequest,
  QuestionPart,
  TaskListPausedRun,
} from "@/lib/api/generated/model";

/**
 * A REQUEST AS THE SERVER SENDS IT, for a test's requests read. Each builder takes what the Bot or
 * OpenBot gave (a question and its reason, a connected Bot's prompt, an action's words and its rule's
 * reason, a paused run) and puts it where the server puts it, so a test sees the shape a person's
 * screen sees. Every builder returns the API's own generated type: a fixture that drifts from the
 * type fails the type check.
 *
 * WHY. A dock test built its question by hand, with a short subject and the Bot's words in the
 * message. The server never sends that: it gives a question's words whole as the subject, and the
 * Bot's reason as the message. The card drew the message as markdown and its heading as plain text,
 * the test passed, and a real Bot's list showed as one run-on line with its `**` as typed.
 *
 * Where each field comes from, as the server builds it:
 * - a question (`ask_person`): subject is the question whole, message its reason or null, and
 *   `question` the record listQuestions gives;
 * - a connected Bot's interrupt (AG-UI): subject is the interrupt's own prompt whole, message null,
 *   answered in the conversation;
 * - an approval: subject is OpenBot's words for the action, message the rule's reason or null;
 * - a run paused at its limit: subject "Keep going?" (or the card's title), its run in `pausedRun`.
 */

/** Who asks, where, and when: the same on every kind. */
export type Asked = {
  id: string;
  botId: string;
  conversationId: string | null;
  /** The person it waits on. */
  askedFor?: string;
  /** Minutes after 10:00 UTC on 31 December 2026, so each raised in a test is in order. */
  minute?: number;
} & Partial<
  Pick<
    BotRequest,
    | "version"
    | "state"
    | "askingBotId"
    | "canAnswer"
    | "expiresAt"
    | "toolCallId"
    | "job"
    | "later"
    | "receipt"
  >
>;

function common(asked: Asked) {
  const at = new Date(
    Date.UTC(2026, 11, 31, 10, asked.minute ?? 0),
  ).toISOString();
  return {
    id: asked.id,
    version: asked.version ?? 1,
    state: asked.state ?? "open",
    botId: asked.botId,
    askingBotId: asked.askingBotId ?? asked.botId,
    conversationId: asked.conversationId,
    askedFor: asked.askedFor ?? "sam",
    canAnswer: asked.canAnswer ?? true,
    raisedAt: at,
    updatedAt: at,
    expiresAt: asked.expiresAt ?? null,
    toolCallId: asked.toolCallId ?? null,
    job: asked.job ?? null,
    later: asked.later ?? null,
    receipt: asked.receipt ?? null,
  } satisfies Partial<BotRequest>;
}

/** A Bot's question (`ask_person`): its words whole as the subject, its reason as the message. */
export function questionRequest(
  asked: Asked & {
    question: string;
    why?: string;
    options?: string[];
    parts?: QuestionPart[];
    threadId?: string;
  },
): BotRequest {
  return {
    ...common(asked),
    kind: "question",
    answeredIn: "here",
    subject: asked.question,
    message: asked.why ?? null,
    ...(asked.options ? { options: asked.options } : {}),
    interruptId: null,
    responseSchema: null,
    source: { kind: "question", id: asked.id },
    question: {
      id: asked.id,
      botId: asked.askingBotId ?? asked.botId,
      conversationBotId: asked.botId,
      threadId: asked.threadId ?? `thread-${asked.id}`,
      ...(asked.conversationId ? { channelId: asked.conversationId } : {}),
      question: asked.question,
      ...(asked.why ? { why: asked.why } : {}),
      ...(asked.parts ? { parts: asked.parts } : {}),
      createdAt: common(asked).raisedAt,
    },
  };
}

/**
 * A connected Bot that paused its own run (AG-UI's interrupt): its prompt whole as the subject, no
 * message, answered in the conversation.
 */
export function interruptRequest(
  asked: Asked & {
    prompt: string;
    interruptId: string;
    responseSchema?: unknown;
  },
): BotRequest {
  return {
    ...common(asked),
    kind: "question",
    answeredIn: "conversation",
    subject: asked.prompt,
    message: null,
    interruptId: asked.interruptId,
    responseSchema: asked.responseSchema ?? null,
    source: { kind: "interrupt", id: asked.interruptId },
  };
}

/** An approval: OpenBot's words for the action as the subject, the rule's reason as the message. */
export function approvalRequest(
  asked: Asked & {
    says: string;
    reason?: string;
    allowedDecisions?: BotRequest["allowedDecisions"];
    approval?: BotRequest["approval"];
  },
): BotRequest {
  return {
    ...common(asked),
    kind: "approval",
    answeredIn: "here",
    subject: asked.says,
    message: asked.reason ?? null,
    allowedDecisions: asked.allowedDecisions ?? ["allow_once", "deny"],
    interruptId: null,
    responseSchema: null,
    source: { kind: "approval", id: asked.id },
    ...(asked.approval ? { approval: asked.approval } : {}),
  };
}

/** A run paused at its limit: "Keep going?", with the run it paused. */
export function runLimitRequest(
  asked: Asked & { pausedRun: TaskListPausedRun; title?: string },
): BotRequest {
  return {
    ...common(asked),
    kind: "run_limit",
    answeredIn: "here",
    subject: asked.title ?? "Keep going?",
    message: null,
    allowedChoices: ["keep_going", "stop"],
    interruptId: null,
    responseSchema: null,
    source: { kind: "paused_run", id: asked.pausedRun.id },
    pausedRun: asked.pausedRun,
  };
}
