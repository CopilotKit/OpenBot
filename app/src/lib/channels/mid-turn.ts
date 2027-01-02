import {
  isMidTurnMessage,
  midTurnIdOf,
} from "@openbot/shared/mid-turn-message";
import {
  sendMidTurnMessage,
  withdrawMidTurnMessage,
} from "@/lib/api/generated/conversations/conversations";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { personalSignal } from "@/lib/auth/signed-in-person";
import { ClientError } from "@/lib/client";
import { serverSaysNoRun } from "@/lib/copilot/run-truth";

/**
 * A MESSAGE TYPED WHILE THE BOT WORKS, HANDED TO IT FOR ITS NEXT STEP.
 *
 * The composer parks a message typed mid-turn in the queue (`composer/queue.ts`), drawn as Queued.
 * Where the server takes them (`useMidTurnMessages`), a parked message of words alone is also handed
 * to the server, which puts it in front of the Bot at the Bot's next step, as Claude Code, Codex and
 * the Copilot SDK take one (`shared/mid-turn-message.ts`). The turn is not stopped. The Bot's run
 * then streams it into the conversation as the person's message, under the id `mid-turn-<id>`, and
 * the queue lets go of the entry by that id: it leaves the Queued row and is in the transcript where
 * the Bot read it.
 *
 * A turn that ends before another step leaves it unread. Before what is queued goes as the next
 * turn, the app takes every handed message back (`takeBack`): one the Bot read is dropped from the
 * queue, and one it never read goes with the rest, as it always has. Remove and Send now take it back
 * first too.
 *
 * ONLY WORDS. A message with files or a `/` skill waits for the turn to end, as before: a step takes
 * in words, and files and skills are a turn's.
 */

/**
 * Hands not yet answered, by message. A take-back waits for its message's hand first: asked the other
 * way round, the server would answer that it has no such message, and then take it a moment later
 * for a step, while the queue sent it with the next turn as well.
 */
const handing = new Map<string, Promise<boolean>>();

/** Hand a parked message to the Bot for its next step. Whether the server took it. */
export function handToBot(
  conversationId: string,
  message: { id: string; text: string },
): Promise<boolean> {
  const sent = send(conversationId, message);
  handing.set(message.id, sent);
  void sent.finally(() => {
    if (handing.get(message.id) === sent) handing.delete(message.id);
  });
  return sent;
}

async function send(
  conversationId: string,
  message: { id: string; text: string },
): Promise<boolean> {
  const visit = personalSignal();
  try {
    const answer = await sendMidTurnMessage(
      organizationId(),
      conversationId,
      { id: message.id, text: message.text },
      { "Idempotency-Key": idempotencyKey() },
      { signal: visit },
    );
    return answer.message.state !== "returned";
  } catch (error) {
    /*
     * NO RUN GOING THERE ANY MORE IS THE SERVER'S ANSWER ABOUT THE TURN, not only about this message.
     * FOUND ON CANDIDATE 4, 12 DEC 2026: a run's events stalled and the server failed the run, the
     * page went on showing it working, and this 409 was let go, so the message sat "Queued" behind a
     * turn that was over. The page's watch on the run asks the server at once (`run-truth.ts`), the
     * turn ends on its answer, and the message goes as the next one.
     */
    if (
      !visit.aborted &&
      error instanceof ClientError &&
      error.code === "CONVERSATION_NOT_WORKING"
    )
      serverSaysNoRun(conversationId);
    // It waits for the turn's end, as any queued message does.
    return false;
  }
}

/**
 * Take a handed message back: `read` when a step of the Bot's already read it, `returned` when none
 * did and none will. Undefined when the server could not say, which reads as returned: the message
 * goes with the next turn rather than not at all.
 */
export async function takeBack(
  conversationId: string | undefined,
  id: string,
): Promise<"read" | "returned" | undefined> {
  if (conversationId === undefined) return undefined;
  const visit = personalSignal();
  const sending = handing.get(id);
  if (sending && !(await sending)) return "returned";
  if (visit.aborted) return undefined;
  try {
    const answer = await withdrawMidTurnMessage(
      organizationId(),
      conversationId,
      id,
      { "Idempotency-Key": idempotencyKey() },
      { signal: visit },
    );
    return answer.message.state === "read" ? "read" : "returned";
  } catch {
    return undefined;
  }
}

/** The ids of the parked messages a step of the Bot's has read, from the conversation's messages. */
export function readByTheBot(
  messages: readonly { id?: unknown }[],
): ReadonlySet<string> {
  const read = new Set<string>();
  for (const message of messages) {
    if (!isMidTurnMessage(message)) continue;
    const id = midTurnIdOf(String(message.id));
    if (id) read.add(id);
  }
  return read;
}

/** Whether a parked message can be handed to the Bot mid-turn: words, with no files and no skill. */
export function canHandToBot(message: {
  text: string;
  commandIds: readonly string[];
  attachments: readonly unknown[];
}): boolean {
  return (
    message.text.trim().length > 0 &&
    message.commandIds.length === 0 &&
    message.attachments.length === 0
  );
}
