/**
 * Written by scripts/generate-mobile-shared.ts from shared/reply-model.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * WHICH RUN WROTE A REPLY, so the reply can say the model that wrote it (listConversationReplyModels).
 *
 * The server names each run of a conversation's thread by the last message it wrote and the person's
 * message it answered; a transcript holds a reply as the messages it drew between one message of the
 * person's and the next. A reply is the run's whose last message is among its own, else the newest run
 * that answered the message it follows: a thread can keep a reply's words under another id than the
 * app held while it streamed, but never the person's message it answered.
 *
 * One rule for the web app and OpenBot Mobile, so the two never say different models for one reply.
 */

/** One run of the thread, as listConversationReplyModels lists it. */
export type ReplyRunModel = {
  runId: string;
  askedMessageId: string | null;
  lastMessageId: string | null;
  model: string;
  name: string;
};

/** A reply as a transcript holds it. */
export type ReplyAnchors = {
  /** The ids of every message drawn for the reply: its words, steps and cards. */
  messageIds: readonly string[];
  /** The id of the person's message the reply follows, or null where none comes before it. */
  askedMessageId: string | null;
};

/**
 * The run that wrote `reply` among `runs` (newest first, as the list gives them), or undefined where
 * none of them is known to have.
 */
export function replyRunModel<T extends ReplyRunModel>(
  reply: ReplyAnchors,
  runs: readonly T[],
): T | undefined {
  const own = new Set(reply.messageIds);
  const byLast = runs.find(
    (run) => run.lastMessageId !== null && own.has(run.lastMessageId),
  );
  if (byLast) return byLast;
  if (reply.askedMessageId === null) return undefined;
  return runs.find((run) => run.askedMessageId === reply.askedMessageId);
}

/**
 * What a reply is, in the thread's own messages (`messages`, in order), for `replyRunModel`. `replies`
 * are the ids of every reply's last words in the transcript; `reply` is one of them.
 *
 * Its messages are those after the person's message or the reply before it, through the next reply's
 * or the next message of the person's, so the steps a run took after its words are its own. The
 * message it follows is named only for the first reply after a message of the person's: a Bot woken
 * again in the same turn (another Bot's answer arrived) answers that message too, and its later
 * replies are found by their own messages alone.
 *
 * Another Bot's answer carried home (`carried`: the web app reads it from the message's id, the
 * phone from its `answeredBy`) is the one message that run wrote, and never one of another reply's.
 */
export function replyAnchors(
  messages: readonly ThreadMessage[],
  replies: ReadonlySet<string>,
  reply: string,
): ReplyAnchors {
  const at = messages.findIndex((message) => message.id === reply);
  if (at < 0 || messages[at]?.carried)
    return { messageIds: [reply], askedMessageId: null };
  const bound = (index: number) => {
    const message = messages[index];
    return message === undefined || message.person || replies.has(message.id);
  };
  let start = at;
  while (start > 0 && !bound(start - 1)) start -= 1;
  let end = at;
  while (end + 1 < messages.length && !bound(end + 1)) end += 1;
  const before = start > 0 ? messages[start - 1] : undefined;
  return {
    messageIds: messages
      .slice(start, end + 1)
      .filter((message) => !message.carried)
      .map((message) => message.id),
    askedMessageId: before?.person ? before.id : null,
  };
}

/** A message of the thread, as `replyAnchors` reads it. */
export type ThreadMessage = {
  id: string;
  /** The person's own message. */
  person: boolean;
  /** Another Bot's answer carried home into this conversation. */
  carried: boolean;
};

/** What the reply's options say of its model: "Model: Claude Sonnet 4.5". */
export function replyModelLine(name: string): string {
  return `Model: ${name}`;
}
