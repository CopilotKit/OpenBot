import { useCallback, useSyncExternalStore } from "react";
import { keptByThePage } from "@/lib/page-memory";

/**
 * WHAT A CONVERSATION'S MESSAGE BOX IS STILL SENDING, FOR ANYTHING ELSE ON THE SCREEN TO ASK.
 *
 * The box alone knows a Send is out and not yet a message (its `isSubmitting`, cleared only once the
 * send has become a message or failed) and which files on its strip are still uploading. Hand back
 * has to wait for both (the design: "While an outgoing item is queued, committed without a receipt
 * or still uploading, block Hand back"), so the box publishes them here, by conversation, as the
 * queue is kept by conversation (`queue-store.ts`). In memory, for this tab: a reload ends both.
 */
export type Outgoing = {
  /** A Send the server has not yet confirmed as a message. */
  sending: boolean;
  /** Files on the box's strip still uploading. */
  uploading: number;
};

const NOTHING: Outgoing = { sending: false, uploading: 0 };
const held = new Map<string, Outgoing>();
const listeners = new Map<string, Set<() => void>>();

/** Say what the box of `conversationId` is sending now. */
export function setOutgoingIn(conversationId: string, now: Outgoing): void {
  const before = held.get(conversationId) ?? NOTHING;
  if (before.sending === now.sending && before.uploading === now.uploading)
    return;
  if (!now.sending && now.uploading === 0) held.delete(conversationId);
  else held.set(conversationId, { ...now });
  for (const listener of [...(listeners.get(conversationId) ?? [])]) listener();
}

/** What the box of `conversationId` is sending now. The same object until it changes. */
export function outgoingIn(conversationId: string): Outgoing {
  return held.get(conversationId) ?? NOTHING;
}

/** What the box of `conversationId` is sending, kept current as it changes. */
export function useOutgoingIn(conversationId: string): Outgoing {
  return useSyncExternalStore(
    useCallback(
      (changed: () => void) => {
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
    () => outgoingIn(conversationId),
  );
}

/** Nothing being sent anywhere, as in a tab just opened. */
export function forgetOutgoing(): void {
  const keys = [...held.keys()];
  held.clear();
  for (const key of keys)
    for (const listener of [...(listeners.get(key) ?? [])]) listener();
}
keptByThePage(forgetOutgoing);
