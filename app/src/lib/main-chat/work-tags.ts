import type { MessageWork } from "@/lib/api/generated/model";

/**
 * WHAT A MESSAGE SAYS ABOUT THE WORK IT BELONGS TO, read in one place.
 *
 * A Bot's main chat holds the person's asks and the Bot's word on each piece of work it started for
 * them: the acknowledgement when it starts, progress while it runs, the request it puts to the person,
 * the result. The server tags each message with its `work` (`MessageWork`): in history on the message
 * itself, and live in the AG-UI custom event `openbot.message-work`, for a built-in Bot and a Bot
 * connected over plain AG-UI alike. Never read from the words.
 *
 * Every rule in this folder reads the tag through `workTagOf`, so the server's names are known here
 * and nowhere else. A message with no tag, or a kind this app doesn't know, is a plain message and is
 * always shown: a wrong or missing tag must never hide something the person needs to read.
 */

/** What a message is, as far as the work goes. */
export type WorkKind =
  /** "I'll check the signup PRs": the Bot took the work on. Never unread. */
  | "ack"
  /** A step along the way. Never unread; replaced by the next word on the same job. */
  | "progress"
  /** The work's outcome (`failed` when it failed or was stopped). */
  | "result"
  /** The Bot asks the person something about the job: a question or an approval (`requestId`). */
  | "question";

export type WorkTag = {
  kind?: WorkKind;
  /** The jobs this message is about. */
  jobIds: readonly string[];
  /** On a Bot's question, the request it asks; on the person's message, the request it answers. */
  requestId?: string;
  /** The subthread the job is worked in. */
  subthreadId?: string;
  /**
   * A result saying the job failed or was stopped (a Stop's receipt and its outcome included); on an
   * older combined result, that one of its jobs did.
   */
  failed?: boolean;
};

const KINDS: Readonly<Record<string, WorkKind>> = {
  acknowledgement: "ack",
  progress: "progress",
  result: "result",
  request: "question",
};

/** The name of the AG-UI custom event that tags a live message: `{ messageId, ...MessageWork }`. */
export const MESSAGE_WORK_EVENT = "openbot.message-work";

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * A message's work tag from the server's `MessageWork`, or null when it has none. Anything malformed
 * is read as no tag, so the message is shown plainly.
 */
export function workTag(work: unknown): WorkTag | null {
  if (typeof work !== "object" || work === null) return null;
  const raw = work as Partial<Record<keyof MessageWork, unknown>>;
  const kind = KINDS[text(raw.kind) ?? ""];
  const requestId = text(raw.requestId);
  // A kind this app doesn't know is a plain message; only the request it answers still counts.
  if (!kind) return requestId ? { jobIds: [], requestId } : null;
  /* Each job's result is its own message now, naming its job in `taskId`. `taskIds` is read only for
   * older messages: before that, one result for several jobs started by one message named them all
   * (in the order they started), posted once every one had finished or failed. History keeps those
   * combined results, so they still tag every job they cover. */
  const many = raw.taskIds;
  const jobIds = [
    ...new Set(
      [raw.taskId, ...(Array.isArray(many) ? many : [])]
        .map(text)
        .filter((id): id is string => id !== undefined),
    ),
  ];
  const tag: WorkTag = { kind, jobIds };
  if (requestId) tag.requestId = requestId;
  const subthreadId = text(raw.conversationId);
  if (subthreadId) tag.subthreadId = subthreadId;
  if (raw.failed === true) tag.failed = true;
  return tag;
}

/** The work tag of a message as history gives it (`ConversationMessage.work`). */
export function workTagOf(message: unknown): WorkTag | null {
  if (typeof message !== "object" || message === null) return null;
  return workTag((message as { work?: unknown }).work);
}

/**
 * The tag an `openbot.message-work` custom event carries, with the message it tags; null for any other
 * event or a malformed one.
 */
export function workFromEvent(
  name: unknown,
  value: unknown,
): { messageId: string; tag: WorkTag } | null {
  if (name !== MESSAGE_WORK_EVENT) return null;
  if (typeof value !== "object" || value === null) return null;
  const messageId = text((value as { messageId?: unknown }).messageId);
  const tag = workTag(value);
  return messageId && tag ? { messageId, tag } : null;
}
