import {
  conversationDecisionLine,
  conversationState,
  shownDecision,
} from "@openbot/shared/conversation-state";
import { cn } from "@/lib/utils";

/**
 * A conversation's state on its row, in the new design's words, as the design draws a Bot's Activity:
 * the state, then when ("Working · 10:48 AM"). The state is the server's (listConversations `state`,
 * shared/conversation-state.ts); an app never works it out. Where the server says none (one from
 * before it), the row says only when, as it did.
 *
 * Given the conversation's `decision` too (how the person answered its newest approval), the
 * decision's word stands in the state's place where the design draws it ("Approved · 10:18 AM"):
 * never over a state that waits on the person or a Bot at work (`shownDecision`).
 *
 * Marked with the state (`data-conversation-state`) and any decision shown
 * (`data-conversation-decision`) for whatever reads it, and read as one line of text, as a person
 * sees it. Muted, as the row's second line: the design sets the state in the row's own words, not as
 * a badge.
 *
 * The phone draws the same line from the same words (mobile/src/conversation-state.tsx).
 */
export function ConversationStateLine({
  state,
  decision,
  when,
  className,
}: {
  /** The conversation's `state` as the server sent it; absent or unknown draws no state. */
  state: unknown;
  /** The conversation's `decision` as the server sent it, where the row shows it; absent draws none. */
  decision?: unknown;
  /** When, as the row writes it (its time or day), or null for none. */
  when: string | null;
  className?: string;
}) {
  const known = conversationState(state);
  const shown = shownDecision(state, decision);
  const line = conversationDecisionLine(state, decision, when);
  if (!line) return null;
  return (
    <span
      className={cn(
        "min-w-0 truncate text-muted-foreground text-xs",
        className,
      )}
      data-conversation-decision={shown ?? undefined}
      data-conversation-state={known ?? undefined}
    >
      {line}
    </span>
  );
}
