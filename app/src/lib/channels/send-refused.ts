import { ClientError } from "@/lib/client";
import { PLAN_REQUIRED } from "@/lib/plan/card-needed";

/**
 * A SEND THE SERVER REFUSED FOR GOOD, said as what it is, with the one way on that helps.
 *
 * Every step of a send that fails says so (channel-chat.tsx `sayUnsaid`). A step the server refuses
 * and marks `retryable: false` (the problem document every refusal carries, api/openapi/common.yaml)
 * can only fail the same way again, so Try again, which sends the same words the same way, would
 * only fail again. The leaders do the same: ChatGPT answers a conversation it can't go on with one
 * way on, "Start new chat", and no Retry; Claude Code retries what may pass by itself and, for what
 * can't, names the fix ("Login expired · Please run /login").
 *
 * So such a refusal is said in the person's words, by the server's code, and offers the way on that
 * helps where there is one: a new conversation with the Bot the message was for, carrying the words,
 * when this conversation can't take the message. The words stay in the box either way. A code this
 * table doesn't know still says plainly that the message can't be sent here.
 *
 * One table for every step of a send: adding a Bot, the message to a group, and anything else that
 * answers with a problem document. A failure that may pass if sent again (no answer, a timeout, too
 * many requests, a server error, or a refusal marked `retryable: true`) is not one of these: it keeps
 * Try again.
 */
export type SendRefused = {
  /** What the person reads. */
  readonly message: string;
  /** The server's code, kept to say which refusal it was. */
  readonly code: string;
  /** The way on that helps: a new conversation with the message's Bot, carrying the words. */
  readonly way?: "new-conversation";
};

/**
 * What each refusal says, and its way on. Each sentence says what happened in the person's words and
 * the one thing they can do: the notice's Start a new conversation where it offers one, else who to
 * ask (app/tests/failure-words.test.ts reads every entry).
 */
export const SEND_REFUSED_SAID: Readonly<
  Record<string, Omit<SendRefused, "code">>
> = {
  // Gone, taken out of it, or (adding a Bot) a conversation that takes only its one Bot.
  CONVERSATION_NOT_FOUND: {
    message:
      "This conversation can't take your message, so it wasn't sent. Start a new conversation to send it.",
    way: "new-conversation",
  },
  CONVERSATION_BOT_LIMIT: {
    message:
      "This conversation can't take another Bot, so your message wasn't sent. Start a new conversation to send it.",
    way: "new-conversation",
  },
  SHARED_CONVERSATIONS_OFF: {
    message:
      "Shared conversations aren't available to you right now, so your message wasn't sent. Start a new conversation to send it.",
    way: "new-conversation",
  },
  CONVERSATION_READ_ONLY: {
    message:
      "You can read this conversation, but not post in it, so your message wasn't sent. Ask someone in it to add you if you need to post.",
  },
  BOT_NOT_FOUND: {
    message:
      "That Bot isn't available to you, so your message wasn't sent. Ask an admin if you need it.",
  },
  PERMISSION_DENIED: {
    message:
      "You don't have access to send this here, so your message wasn't sent. Ask an admin if you need it.",
  },
  FORBIDDEN: {
    message:
      "You don't have access to send this here, so your message wasn't sent. Ask an admin if you need it.",
  },
};

/**
 * Whether `code` is a refusal this table knows: one that needs somebody to change something before
 * the same message can go, so no Try again (`sendsAgain` in lib/copilot/stopped-turn.ts).
 */
export function refusedForGood(code: string | undefined): boolean {
  return code !== undefined && Object.hasOwn(SEND_REFUSED_SAID, code);
}

/** Said for a refusal this table doesn't know. */
export const CANT_SEND_HERE =
  "This message can't be sent here. Your words are still in the box, so you can start a new conversation with them.";

/**
 * The refusal `error` is, when the server refused a step of a send for good (`retryable: false`);
 * null for anything that may pass if sent again, and for anything that isn't the server's refusal.
 * Signing in again has its own way (401), so it is not one of these.
 */
export function sendRefused(error: unknown): SendRefused | null {
  if (!(error instanceof ClientError)) return null;
  if (error.body?.retryable !== false || error.status === 401) return null;
  const code = error.code ?? "";
  const known = SEND_REFUSED_SAID[code];
  if (known) return { ...known, code };
  // A plan the organization needs says its own next step; Add a card is drawn beside it.
  if (code === PLAN_REQUIRED && error.said)
    return { message: `${error.said} Your message wasn't sent.`, code };
  return { message: CANT_SEND_HERE, code };
}
