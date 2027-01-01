/**
 * Written by scripts/generate-mobile-shared.ts from shared/transcript-head.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * WHAT HEADS A CONVERSATION'S TRANSCRIPT, said once for every app: the web app and OpenBot Desktop
 * (app/src/components/channels/channel-chat.tsx) and OpenBot Mobile (its copy, mobile/src/shared-copy/transcript-head.ts,
 * written by scripts/generate-mobile-shared.ts). It imports nothing, so the phone's copy is this file word for word.
 *
 * Keyed on where the conversation sits, from the server's own fields, never on who spoke in it:
 * - A Bot's main chat: its first view while nothing is said in it (the design's `mainHistory` draws `firstView` for a chat
 *   with no turns), then the Bot's introduction as today's conversations have it.
 * - A subthread: nothing. Its heading names it (the subthread's subject, with Back to its Bot), and its messages follow
 *   (the design's `baseMessages` draws no introduction for a subthread that exists). The one exception is a subthread the
 *   person started with nothing in it yet: it opens on a new subthread's first view, as the design's draft (`welcome`)
 *   does. A subthread a Bot started never does, even before its first message ("Waiting for its first run").
 * - Anything else (today's conversations, or any conversation where the new design's main chats are off): the Bot's
 *   introduction, as today.
 *
 * FOUND ON STAGING (1.5, candidate 252): a subthread a Bot started opened with the Bot's big introduction (its orb, name
 * and what it does) above its first message. The web app drew the introduction on every conversation with one Bot, and
 * only the main chat's first view was keyed on where the conversation sits.
 */

/** The fields of a conversation this reads, as the server lists and gives them. */
export type HeadFacts = {
  /** It is the person's main chat with its Bot. */
  main?: boolean | null;
  /** The main chat it is a subthread of. */
  originConversationId?: string | null;
  /** Who drives a subthread: "person" or "bot". An open string; anything else is read as the person. */
  driver?: string | null;
  /** The person took the subthread over from the Bot that started it. */
  tookOver?: boolean | null;
};

export type TranscriptHead =
  /** The Bot's first view: its orb, what it does, and what to do first. */
  | "bot-first-view"
  /** A new subthread's first view: the Bot, its starter, Use a skill and Explore Bots. */
  | "subthread-first-view"
  /** The Bot's introduction above the first message: its orb, its name and what it does. */
  | "bot-intro"
  /** Nothing: the heading names the conversation, and its messages follow. */
  | "none";

/**
 * Who started a subthread: the Bot when the Bot drives it, or drove it until the person took it over; otherwise the
 * person. A driver this doesn't know is read as the person's, as the message box reads it.
 */
export function subthreadStartedBy(facts: HeadFacts): "person" | "bot" {
  return facts.driver === "bot" || facts.tookOver === true ? "bot" : "person";
}

/**
 * What heads the transcript. `conversation` is null where the new design's main chats are off, and the screen is
 * today's. `empty` is whether nothing is said in it yet, once its history is read: never while it is still read.
 */
export function transcriptHead(
  conversation: HeadFacts | null,
  empty: boolean,
): TranscriptHead {
  if (conversation === null) return "bot-intro";
  if (conversation.main === true) return empty ? "bot-first-view" : "bot-intro";
  if (conversation.originConversationId)
    return empty && subthreadStartedBy(conversation) === "person"
      ? "subthread-first-view"
      : "none";
  return "bot-intro";
}
