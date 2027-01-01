/**
 * Written by scripts/generate-mobile-shared.ts from shared/conversation-state.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * Where a conversation stands, as one word on its row, said once for every app: the web app
 * (app/src/components/conversations/conversation-state.tsx) and OpenBot Mobile (its copy,
 * mobile/src/shared-copy/conversation-state.ts, written by scripts/generate-mobile-shared.ts, drawn by
 * mobile/src/conversation-state.tsx). It imports nothing, so the phone's copy is this file word for word.
 *
 * THE SERVER DECIDES IT (listConversations' `state` on each conversation, ConversationState in the API), from
 * what it already keeps: an approval of the person's waits there (approval), a question of theirs or a run paused
 * at its limit does (input), a Bot is working there (working), a Bot said the last thing (done), anything else
 * (idle). No app works it out for itself, so a row reads the same on the web and on the phone, and after a reload.
 *
 * In the new design's words (its states: Approval, Needs input, Working, Done, Idle), drawn after the row's time
 * as the design draws a Bot's Activity: "Working · 10:48 AM".
 *
 * FOUND ON STAGING (1.5): a Bot's Activity listed its conversations with a time only, so a finished run could not
 * be told from one waiting on the person, which is the point of that page.
 */

/** The states the server says, in the order it checks them. */
export const CONVERSATION_STATES = [
  "approval",
  "input",
  "working",
  "done",
  "idle",
] as const;

export type ConversationStateKey = (typeof CONVERSATION_STATES)[number];

/** Each state in the design's words. */
export const CONVERSATION_STATE_WORDS: Record<ConversationStateKey, string> = {
  approval: "Approval",
  input: "Needs input",
  working: "Working",
  done: "Done",
  idle: "Idle",
};

/**
 * The state the server said, or null for none: absent (a server from before it), or a word this app doesn't know,
 * which it draws nothing for rather than guessing.
 */
export function conversationState(value: unknown): ConversationStateKey | null {
  return typeof value === "string" &&
    (CONVERSATION_STATES as readonly string[]).includes(value)
    ? (value as ConversationStateKey)
    : null;
}

/** Whether the state waits on the person: an approval, or a question or a paused run. */
export function waitsOnPerson(state: ConversationStateKey | null): boolean {
  return state === "approval" || state === "input";
}

/**
 * A row's line: the state's word, then when, as the design writes it ("Working · 10:48 AM"). Only the time where
 * no state is known, only the word where no time is.
 */
export function conversationStateLine(
  value: unknown,
  when: string | null,
): string {
  const state = conversationState(value);
  const word = state ? CONVERSATION_STATE_WORDS[state] : null;
  return [word, when].filter((part) => part).join(" · ");
}
