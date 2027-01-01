import { Text } from "./components";
import {
  conversationState,
  conversationStateLine,
} from "./shared-copy/conversation-state";

/**
 * A conversation's state on its row, in the new design's words: the state, then when ("Working ·
 * 10:48 AM"). The web app's ConversationStateLine (app/src/components/channels/conversation-state.tsx)
 * from the same words (shared/conversation-state.ts, this app's copy in shared-copy/). The state is
 * the server's (listConversations `state`); absent or unknown, the row says only when.
 *
 * Muted, in a row's second line, as the phone's rows set it (subthreads/row.tsx).
 */
export function ConversationStateLine({
  state,
  when,
}: {
  /** The conversation's `state` as the server sent it. */
  state: unknown;
  /** When, as the row writes it, or null for none. */
  when: string | null;
}) {
  const known = conversationState(state);
  const line = conversationStateLine(known, when);
  if (!line) return null;
  return (
    <Text
      tone="muted"
      numberOfLines={1}
      className="mt-0.5 text-[13px] leading-[19px]"
      testID={known ? `conversation-state-${known}` : undefined}
    >
      {line}
    </Text>
  );
}
