import { useEffect } from "react";

/*
 * WHICH CONVERSATIONS THIS PAGE SHOWS, AND WHETHER THE PERSON CAN SEE THEM, told to the server on the
 * conversation events socket (`conversationView` in api/asyncapi.yaml; `use-channel-events.ts` sends
 * it). The server counts a Bot's run as watched only while its own conversation is on a screen the
 * person can see: a run left working in one tab while they work in another is a run nobody watches,
 * and ends with what it found rather than waiting on a question nobody will answer.
 *
 * Seen is the Page Visibility API's: `document.visibilityState` is `visible`. A tab in the background
 * and a minimized window (OpenBot Desktop's web view says so itself) are hidden, and a hidden tab
 * watches nothing, as Claude Code counts a terminal you aren't viewing as away.
 *
 * Every screen that shows a conversation says so through `useConversationOnScreen`, which
 * `useMarkOpenChannelRead` (mark-read.ts) calls for each of them: one conversation, a group, the Chief
 * of Staff's chat.
 */

export type ConversationView = {
  conversationIds: string[];
  visible: boolean;
};

/** The conversations on screen, one entry per screen that shows one (a screen may show the same one twice). */
const onScreen = new Map<symbol, string>();
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of [...listeners]) listener();
}

/** Show `channelId` as on screen until the returned function is called. */
export function showConversation(channelId: string): () => void {
  const entry = Symbol(channelId);
  onScreen.set(entry, channelId);
  changed();
  return () => {
    if (onScreen.delete(entry)) changed();
  };
}

/** Say this conversation is on screen while the calling component shows it. */
export function useConversationOnScreen(channelId: string | undefined): void {
  useEffect(
    () => (channelId ? showConversation(channelId) : undefined),
    [channelId],
  );
}

/** What this page shows now, as the server is told it. */
export function conversationViewNow(): ConversationView {
  return {
    conversationIds: [...new Set(onScreen.values())].sort(),
    visible:
      typeof document === "undefined" || document.visibilityState === "visible",
  };
}

/**
 * Be told what this page shows now, and again each time the conversations on screen or their
 * visibility change, never the same view twice in a row. Returns how to stop being told.
 */
export function watchConversationView(
  tell: (view: ConversationView) => void,
): () => void {
  let last: string | undefined;
  const update = () => {
    const view = conversationViewNow();
    const key = JSON.stringify(view);
    if (key === last) return;
    last = key;
    tell(view);
  };
  listeners.add(update);
  if (typeof document !== "undefined")
    document.addEventListener("visibilitychange", update);
  update();
  return () => {
    listeners.delete(update);
    if (typeof document !== "undefined")
      document.removeEventListener("visibilitychange", update);
  };
}
