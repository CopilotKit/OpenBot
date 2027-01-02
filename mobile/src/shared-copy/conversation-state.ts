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

/*
 * HOW THE PERSON ANSWERED THE CONVERSATION'S NEWEST APPROVAL (listConversations' `decision`, ConversationDecision
 * in the API), said by the server as the state is: approved (any allow answer) or declined (deny). Absent while
 * that approval waits, and where none was answered.
 *
 * The design's Activity says it in place of the state's word ("Approved · 10:18 AM", its `t.decision||state`),
 * as it draws it the moment the approval is answered and the run settles. A row whose state waits on the person
 * (approval, input) or has a Bot working keeps that word: the decision never hides what is live now.
 */

/** The decisions the server says. */
export const CONVERSATION_DECISIONS = ["approved", "declined"] as const;

export type ConversationDecisionKey = (typeof CONVERSATION_DECISIONS)[number];

/** Each decision in the design's words. */
export const CONVERSATION_DECISION_WORDS: Record<
  ConversationDecisionKey,
  string
> = {
  approved: "Approved",
  declined: "Declined",
};

/** The decision the server said, or null for none or a word this app doesn't know. */
export function conversationDecision(
  value: unknown,
): ConversationDecisionKey | null {
  return typeof value === "string" &&
    (CONVERSATION_DECISIONS as readonly string[]).includes(value)
    ? (value as ConversationDecisionKey)
    : null;
}

/**
 * The decision a row shows in place of its state's word: the server's decision, unless the state waits on the
 * person or a Bot is working there now.
 */
export function shownDecision(
  state: unknown,
  decision: unknown,
): ConversationDecisionKey | null {
  const known = conversationState(state);
  if (waitsOnPerson(known) || known === "working") return null;
  return conversationDecision(decision);
}

/** A row's line with its decision: the decision's word in place of the state's, where it shows (`shownDecision`). */
export function conversationDecisionLine(
  state: unknown,
  decision: unknown,
  when: string | null,
): string {
  const shown = shownDecision(state, decision);
  if (!shown) return conversationStateLine(state, when);
  return [CONVERSATION_DECISION_WORDS[shown], when]
    .filter((part) => part)
    .join(" · ");
}
