import { useCallback } from "react";
import { useOutgoingIn } from "@/components/channels/composer/outgoing";
import {
  conversationQueueKey,
  useQueuedCount,
} from "@/components/channels/composer/queue-store";
import {
  conversationDraftKey,
  hasUnsentDraft,
} from "@/components/channels/composer/saved-draft";
import { handBackBlocked } from "@/lib/main-chat/driver";

/**
 * EVERYTHING HAND BACK WAITS ON, AND WHAT IT KEEPS, IN ONE PLACE.
 *
 * Read from where the message box keeps each, under the conversation's own names, so no caller can
 * leave one out: its queue (`queue-store.ts`), what it is still sending and uploading (`outgoing.ts`),
 * and its unsent draft (`saved-draft.ts`). They used to be inputs the screen was to pass, and it never
 * did, so a hand back went with a message still queued and the server refused it.
 */
export function useHandBackBlockers(
  conversationId: string,
  inCall: boolean,
): {
  /** Why Hand back can't go now, or null (`handBackBlocked`). */
  blocked: string | null;
  /** Whether something typed in the box is unsent now: read as the dialog opens. */
  unsentNow: () => boolean;
} {
  const queued = useQueuedCount(conversationQueueKey(conversationId));
  const { sending, uploading } = useOutgoingIn(conversationId);
  const unsentNow = useCallback(
    () => hasUnsentDraft(conversationDraftKey(conversationId)),
    [conversationId],
  );
  return {
    blocked: handBackBlocked({ inCall, queued, sending, uploading }),
    unsentNow,
  };
}
