/**
 * What the message box does while the dock has a reply open to one request: its own words, kept apart from the
 * conversation's draft by the request and its version (./dock-memory.ts), and its own Send, which answers that request
 * and nothing else. The dock (./request-dock.tsx) says which reply is open; the message box reads it with
 * `useDockReply` and, while there is one, writes into it, says its placeholder, and hides what doesn't apply to an
 * answer (adding files, mentions, the model, the approval menu).
 *
 * A reply whose request was answered elsewhere or changed stays the person's: it can be copied or let go from the
 * dock, never sent (`sendable` false), and its words never move into another field.
 */
import { useSyncExternalStore } from "react";
import { onOrganizationMoved } from "../api";
import { createDockMemory } from "./dock-memory";

/** Every conversation's selection and reply words, for the app's run (forgotten on another organization). */
export const dockMemory = createDockMemory();
onOrganizationMoved(() => dockMemory.forgetAll());

export type DockReply = {
  requestId: string;
  /** Where its words are kept: `replyDraftKey(botId, requestId, version)`. */
  draftKey: string;
  /** "Reply to Pipeline impact", the message box's name for a screen reader. */
  label: string;
  placeholder: string;
  /** False once its request was answered elsewhere or changed: the words can be copied, not sent. */
  sendable: boolean;
  /** Answer the request with the words in the box. Resolves once the server took them. */
  send: (text: string) => Promise<void>;
  /** Close the reply and keep its words, for Resume reply. */
  close: () => void;
  /** Changes each time the reply opens, so the message box takes the focus then. */
  opened: number;
};

const replies = new Map<string, DockReply>();
const listeners = new Set<() => void>();
const told = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The dock says the reply open in its conversation, or none. */
export function showDockReply(conversationId: string, reply: DockReply | null) {
  const before = replies.get(conversationId) ?? null;
  if (before === reply) return;
  if (reply) replies.set(conversationId, reply);
  else replies.delete(conversationId);
  told();
}

/** The reply open in a conversation's dock, for its message box, or null. */
export function useDockReply(conversationId: string | undefined): {
  reply: DockReply | null;
  /** The reply's words, as the message box shows them. */
  draft: string;
  setDraft: (text: string) => void;
} {
  const reply = useSyncExternalStore(subscribe, () =>
    conversationId ? (replies.get(conversationId) ?? null) : null,
  );
  const draft = useSyncExternalStore(dockMemory.subscribe, () =>
    reply ? dockMemory.replyText(reply.draftKey) : "",
  );
  return {
    reply,
    draft,
    setDraft: (text) => {
      if (reply) dockMemory.setReplyText(reply.draftKey, text);
    },
  };
}
