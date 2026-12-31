import { useCallback } from "react";
import { keptByThePage } from "@/lib/page-memory";

/**
 * WORDS TO SEND AS A CONVERSATION'S BOX OPENS, ONCE, BECAUSE THE PERSON PRESSED SOMETHING THAT SAID
 * SO: the design's "Give a task" → "Start task", which opens the Bot's main chat and sends the task.
 *
 * Opening a screen never acts on its own: this is only ever set by a press, just before it opens the
 * conversation. So it is held in memory alone, never in the address and never in storage: a reload,
 * a link or the back button finds nothing here. And it is taken as it is read: the box that opens
 * takes it and sends it, and a box opened again (a remount, a second view) finds nothing to send.
 *
 * The box sends it through its own Send, so everything a Send does holds: a Bot still working parks
 * it as queued, a card still needed asks first, and a send refused puts the words back in the box
 * for the person to send again. A box already holding a draft doesn't send over it: the words go in
 * the box ahead of the draft, for the person to send.
 */
const waiting = new Map<string, string>();

/** Send `words` in `conversationId` as its message box opens next, once. Called from a press. */
export function sendOnOpen(conversationId: string, words: string): void {
  const trimmed = words.trim();
  if (trimmed) waiting.set(conversationId, trimmed);
  else waiting.delete(conversationId);
}

/** The words waiting to go as this conversation's box opens, taken: nobody finds them again. */
export function takeSendOnOpen(conversationId: string): string | undefined {
  const words = waiting.get(conversationId);
  waiting.delete(conversationId);
  return words;
}

/** For a press that opens a conversation and sends in it: `send(conversationId, words)`, then open it. */
export function useSendOnOpen(): (
  conversationId: string,
  words: string,
) => void {
  return useCallback(sendOnOpen, []);
}

/** Nothing waiting, as in a tab just opened (a reload). */
export function forgetSendOnOpen(): void {
  waiting.clear();
}
keptByThePage(forgetSendOnOpen);
