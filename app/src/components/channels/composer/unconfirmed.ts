import { useCallback, useSyncExternalStore } from "react";
import { keptByThePage } from "@/lib/page-memory";
import { personalMemory } from "@/lib/personal-memory";

/**
 * A MESSAGE THE SERVER HAS NOT CONFIRMED YET, BY CONVERSATION (R14).
 *
 * From Send until the server starts the run that answers it (RUN_STARTED, the message's receipt), a
 * message is drawn as sent but nobody can say the Bot has it. A correction typed in that window waits
 * its turn (queued); it is linked to the message it corrects ("Correction to: ..."), and both say
 * their delivery is not confirmed yet, as the design's work identity asks: never drawn as delivered
 * before the server said so. Cleared at the receipt, or when the send failed (its words go back in
 * the box, said as not sent). In memory, for this tab: a reload reads the thread instead.
 */
export type Unconfirmed = { id: string; words: string };

/** The person's own words (`personalMemory`), so the next person in this tab never sees them. */
const held = personalMemory<Unconfirmed>("openbot:unconfirmed:");
const listeners = new Map<string, Set<() => void>>();

function tell(conversationId: string) {
  for (const listener of [...(listeners.get(conversationId) ?? [])]) listener();
}

/** The message just sent in `conversationId`, not confirmed yet; null once it is (or failed). */
export function setUnconfirmedIn(
  conversationId: string,
  message: Unconfirmed | null,
): void {
  const before = held.get(conversationId);
  if (before?.id === message?.id) return;
  if (message) held.set(conversationId, message);
  else held.delete(conversationId);
  tell(conversationId);
}

/** The message not confirmed yet in `conversationId`, kept current; null when there is none. */
export function useUnconfirmedIn(
  conversationId: string | undefined,
): Unconfirmed | null {
  return useSyncExternalStore(
    useCallback(
      (changed: () => void) => {
        if (!conversationId) return () => undefined;
        let forKey = listeners.get(conversationId);
        if (!forKey) {
          forKey = new Set();
          listeners.set(conversationId, forKey);
        }
        forKey.add(changed);
        return () => {
          forKey.delete(changed);
          if (forKey.size === 0) listeners.delete(conversationId);
        };
      },
      [conversationId],
    ),
    () => (conversationId ? (held.get(conversationId) ?? null) : null),
    () => null,
  );
}

/** Nothing unconfirmed anywhere, as in a tab just opened. */
export function forgetUnconfirmed(): void {
  held.clear();
  for (const key of [...listeners.keys()]) tell(key);
}
keptByThePage(forgetUnconfirmed);
