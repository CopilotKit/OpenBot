/**
 * EVERY SENTENCE THE CHAT SAYS WHEN A MESSAGE OR A REPLY FAILS, in one place.
 *
 * The people who read these are knowledge workers, not developers. So each one says what happened in
 * their terms, never in OpenBot's parts ("backend", "runtime", "turn", "request"), and the one thing
 * they can do next. That is how the leading assistants word the same failures: ChatGPT's "Something
 * went wrong" with Regenerate or a new chat, Claude's "Claude is unable to respond to your message.
 * Please try again soon.", Gemini's "Something went wrong. Please try again later."
 *
 * `way` is that one thing, and it is only ever a thing the person can really do: press the notice's
 * own button (Try again, Continue), type to the Bot, or ask somebody. `failure-words.test.ts` holds
 * every entry to it, and to a short list of words a person shouldn't have to know.
 *
 * Which notice offers which button is decided elsewhere, by these same constants (channel-chat.tsx
 * `CUT_OFF`, `SENDS_AGAIN` in stopped-turn.ts), so changing the words here changes only the words.
 * One rule does read the words: a sentence that ends "Ask it to carry on." or "Ask the Bot to carry
 * on." offers Continue (`asksToCarryOn`, which the server's own sentences use). So only an entry that
 * already offers Continue ends that way.
 */
import {
  ANSWER_NOT_SENT,
  ANSWER_UNREACHED,
  ANSWER_UNREACHED_DESKTOP,
  NOT_SENT,
  UNREACHED_NOT_SENT,
  UNREACHED_NOT_SENT_DESKTOP,
} from "@openbot/shared/unsent-words";
import { pageSurface } from "@/lib/desktop/shell";

/** The one thing a failure notice tells the person they can do. */
export type FailureWay =
  /** Send it again: the notice's Try again, or the message box. */
  | "try-again"
  /** Have the Bot pick up where it stopped: the notice's Continue, or a message saying so. */
  | "carry-on"
  /** Ask the person who can fix it: an admin, or the Bot's owner. */
  | "ask-someone"
  /** Start a new conversation, the notice's own button. */
  | "new-conversation"
  /**
   * Look at the conversation before sending again: the Bot may already be doing the work, so sending
   * again blindly could do it twice. Said where the notice offers no Try again for that reason.
   */
  | "check-first";

export type FailureWords = {
  /** What the person reads, in a browser tab (and, where `inDesktop` is absent, in Desktop too). */
  readonly words: string;
  /**
   * What the person reads in OpenBot Desktop's window, where the thing to do differs there: quitting
   * and reopening the app, which a browser tab has no way to do.
   */
  readonly inDesktop?: string;
  /** The one thing it tells them to do. */
  readonly way: FailureWay;
};

/** An entry's words where this page is (`pageSurface`): its Desktop words in Desktop's window. */
export function wordsHere(entry: FailureWords): string {
  return pageSurface() === "desktop" && entry.inDesktop
    ? entry.inDesktop
    : entry.words;
}

export const FAILURE_WORDS = {
  /** Upstream words that named something by its id, which is no person's to read. */
  stoppedUnnamed: {
    words:
      "Something went wrong and the Bot stopped. Try again, or ask an admin if it keeps happening.",
    way: "try-again",
  },
  /** A run that failed with no words at all. */
  stoppedSilent: {
    words:
      "The Bot stopped without saying why. Try again, or ask an admin if it keeps happening.",
    way: "try-again",
  },
  /** A later step of a reply refused because the conversation still had one going. */
  threadBusy: {
    words:
      "The Bot was still finishing its last reply, so this step didn't start. Ask it to carry on.",
    way: "carry-on",
  },
  /** The Bot's own stream broke AG-UI's rules and the browser refused it. Offers Continue. */
  unreadableReply: {
    words:
      "The Bot sent something OpenBot couldn't read, so it stopped before it finished. Ask it to carry on.",
    way: "carry-on",
  },
  /** This browser couldn't reach OpenBot for a reply's next step. Offers Continue. */
  cutOff: {
    words:
      "The Bot stopped before it finished because OpenBot stopped answering. What it saved is shown here. Ask it to carry on.",
    way: "carry-on",
  },
  /**
   * OpenBot answered a reply's next step and refused it, with no words for the person. No Continue
   * button here, so it must not end "Ask it to carry on."; the person can still tell it to.
   */
  refusedPartWay: {
    words:
      "OpenBot couldn't go on with the Bot's reply, so it stopped before it finished. What it saved is shown here. Tell it to carry on, or ask an admin if this keeps happening.",
    way: "carry-on",
  },
  /** OpenBot answered opening the conversation and refused it, with no words for the person. */
  connectNotOpened: {
    words:
      "OpenBot couldn't open this conversation. Try again, or ask an admin if it keeps happening.",
    way: "try-again",
  },
  /**
   * The message never reached OpenBot. Offers Try again. Every send says it, Home's, a group's and
   * OpenBot Mobile's too, so it lives with the phone's copy (shared/unsent-words.ts).
   */
  runUnreached: {
    words: UNREACHED_NOT_SENT,
    inDesktop: UNREACHED_NOT_SENT_DESKTOP,
    way: "try-again",
  },
  /** Opening the conversation never reached OpenBot. */
  connectUnreached: {
    words: "Couldn't reach OpenBot. Check your connection and try again.",
    inDesktop: "Couldn't reach OpenBot. Try again, or quit and reopen OpenBot.",
    way: "try-again",
  },
  /** A Bot whose setup OpenBot can't run, though it is still the person's. */
  botCannotRunNotSent: {
    words:
      "This Bot can't run because its setup isn't finished, so your message wasn't sent. Its owner or an admin can finish it in Setup.",
    way: "ask-someone",
  },
  botCannotRun: {
    words:
      "This Bot can't run because its setup isn't finished. Its owner or an admin can finish it in Setup.",
    way: "ask-someone",
  },
  /** The Bot is no longer shared with the person. */
  botNotSharedNotSent: {
    words:
      "This Bot isn't shared with you any more, so your message wasn't sent. Its owner or an admin can share it again.",
    way: "ask-someone",
  },
  botNotShared: {
    words:
      "This Bot isn't shared with you any more. Its owner or an admin can share it again.",
    way: "ask-someone",
  },
  /** The server running the reply stopped part way. Offers Continue. */
  interrupted: {
    words:
      "The Bot was interrupted before it finished. What it saved is shown here. Ask it to carry on.",
    way: "carry-on",
  },
  /** The Bot's own connection, to its model or its address, was cut part way. Offers Continue. */
  connectionCutOff: {
    words:
      "The Bot's connection dropped before it finished. What it saved is shown here. Ask it to carry on.",
    way: "carry-on",
  },
  /** A reply that ended without this browser hearing how. Offers Continue. */
  endedUnheard: {
    words:
      "The Bot stopped before it finished. What it saved is shown here. Ask it to carry on.",
    way: "carry-on",
  },
  /** A reply nothing could be asked about. Offers Continue. */
  unreachable: {
    words:
      "OpenBot lost touch with the Bot before it finished. Continue once OpenBot is back.",
    way: "carry-on",
  },
  /** A reply whose words arrived out of shape and couldn't be read back. Offers Continue. */
  streamBroke: {
    words:
      "Part of this answer didn't come through. Open the conversation again, or ask the Bot to carry on.",
    way: "carry-on",
  },
  /**
   * A message OpenBot answered and failed, with no words for the person, or that never left the
   * browser, its words back in the box: the one sentence every send says for it (a Bot's main chat,
   * a subthread, a group, Home, OpenBot Mobile), so the chat keeps none of its own. Offers Try again.
   * Shared with OpenBot Mobile (shared/unsent-words.ts).
   */
  notSent: {
    words: NOT_SENT,
    way: "try-again",
  },
  /**
   * An answer to a Bot's question that never left the browser, and every answer to a Bot's request
   * or question OpenBot answered and failed with no sentence for the person (an approval, a choice, a
   * file, a reply: lib/channels/unsent.ts `answerLine`). Shared with OpenBot Mobile.
   */
  answerNotSent: {
    words: ANSWER_NOT_SENT,
    way: "try-again",
  },
  /** An answer nothing answered. Shared with OpenBot Mobile. */
  answerUnreached: {
    words: ANSWER_UNREACHED,
    inDesktop: ANSWER_UNREACHED_DESKTOP,
    way: "try-again",
  },
  /** An answer sent while the Bot was still going. */
  answerWhileBusy: {
    words: "The Bot is still finishing its last reply. Try again in a moment.",
    way: "try-again",
  },
  /**
   * Added after a failure's own sentence where the Bot may have started on the work before it failed.
   * No Try again: it could run the work twice (channel-chat.tsx `failedTurn`).
   */
  mayHaveStarted: {
    words: "This may have started. Check before sending again.",
    way: "check-first",
  },
  /**
   * A message sent again as itself (Try again, Send again) that was turned away: it was taken already
   * (another tab's, a moment ago), or this Bot is still working in the conversation.
   */
  notSentAgain: {
    words:
      "This message didn't go again. It's already been sent, or this Bot is still working on it. Check the conversation before sending again.",
    way: "check-first",
  },
  /** A Stop the server didn't take. */
  stopFailed: {
    words: "Couldn't stop the Bot. Try again.",
    way: "try-again",
  },
} satisfies Record<string, FailureWords>;
