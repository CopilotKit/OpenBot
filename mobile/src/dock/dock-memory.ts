/**
 * What the decision dock remembers on this phone, apart from the server: the request each conversation had selected,
 * so a conversation opened again opens on it, and the words of a reply begun to one version of a request. The
 * phone's copy of the web app's rules (app/src/lib/requests/dock-memory.ts): the same draft key, so a reply is bound
 * to one request at one version, and is never sent to a changed one, or to any other.
 *
 * Kept for the app's run only, as the design keeps the selection per visit, and forgotten when the person moves to
 * another organization (./dock-reply.ts). Later is the server's, per version. Kept apart from React Native so
 * its rule is tested on its own.
 */

const REPLY = "request-reply:";

/**
 * Where a reply begun to one version of a request is kept, apart from the conversation's own draft: a changed request
 * is a new decision, and words written to the old one are never sent to it.
 */
export const replyDraftKey = (
  botId: string,
  requestId: string,
  version: number,
) => `${REPLY}${botId}:${requestId}@${version}`;

/** Whether a draft key is a reply to a request (`replyDraftKey`). */
export const isReplyDraftKey = (draftKey: string) => draftKey.startsWith(REPLY);

/**
 * What a conversation showed the last time it was open, and when the newest request it had counted then was raised:
 * opening it again, one the chat asked after that comes first (../shared-copy/dock-order.ts), as on the web.
 */
export type Remembered = { id: string; seen: number | null };

export type DockMemory = {
  /** What `conversationId` showed the last time it was open. */
  rememberedSelection(conversationId: string): Remembered | null;
  rememberSelection(
    conversationId: string,
    id: string | null,
    seen?: number | null,
  ): void;
  /** The words of a reply begun (`replyDraftKey`), or "". */
  replyText(draftKey: string): string;
  setReplyText(draftKey: string, text: string): void;
  forgetReply(draftKey: string): void;
  /** Everything, for another organization or another person. */
  forgetAll(): void;
  /** Told whenever a reply's words change, so a screen showing them draws them again. */
  subscribe(listener: () => void): () => void;
};

export function createDockMemory(): DockMemory {
  const selected = new Map<string, Remembered>();
  const replies = new Map<string, string>();
  const listeners = new Set<() => void>();
  const told = () => {
    for (const listener of listeners) listener();
  };
  return {
    rememberedSelection: (conversationId) =>
      selected.get(conversationId) ?? null,
    rememberSelection(conversationId, id, seen = null) {
      if (id === null) selected.delete(conversationId);
      else selected.set(conversationId, { id, seen });
    },
    replyText: (draftKey) => replies.get(draftKey) ?? "",
    setReplyText(draftKey, text) {
      if ((replies.get(draftKey) ?? "") === text) return;
      if (text) replies.set(draftKey, text);
      else replies.delete(draftKey);
      told();
    },
    forgetReply(draftKey) {
      if (replies.delete(draftKey)) told();
    },
    forgetAll() {
      selected.clear();
      replies.clear();
      told();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
