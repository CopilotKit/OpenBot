/**
 * The conversation the phone shows now, so a notification about it shows nothing: the screen already
 * has what the notification says, and refreshes to show it. And so the server knows which of the
 * person's conversations is in front of them (`conversationView` on the conversation events socket,
 * ./conversation-events.ts): a Bot's run counts as watched only while its own conversation is on
 * screen.
 *
 * Set by the conversation screen while it is the screen in front, and cleared when it is left. A
 * notification only reaches the app's own handler while the app is open, so "on screen" needs no
 * other check.
 */
let shown: string | null = null;

const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of [...listeners]) listener();
}

/** Show `channelId` as the conversation on screen. Returns what clears it again, if it still is. */
export function showConversation(channelId: string): () => void {
  if (shown !== channelId) {
    shown = channelId;
    changed();
  }
  return () => {
    if (shown !== channelId) return;
    shown = null;
    changed();
  };
}

/** The conversation on screen now, if any. */
export function shownConversation(): string | null {
  return shown;
}

/** Be told each time the conversation on screen changes. Returns how to stop being told. */
export function onShownConversation(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The conversation a notification is about: the `channelId` the server put in its data. */
export function conversationOf(data: unknown): string | null {
  if (!data || typeof data !== "object" || !("channelId" in data)) return null;
  const { channelId } = data;
  return typeof channelId === "string" && channelId ? channelId : null;
}

/** Whether a notification is about the conversation on screen now. */
export function aboutShownConversation(data: unknown): boolean {
  return shown !== null && conversationOf(data) === shown;
}
