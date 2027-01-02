import { useCallback } from "react";
import { keptByThePage } from "@/lib/page-memory";
import { personalMemory } from "@/lib/personal-memory";
import { keepUnsent } from "./kept-first-message";

/**
 * A MESSAGE TO SEND AS A CONVERSATION'S BOX OPENS, ONCE, BECAUSE THE PERSON PRESSED SOMETHING THAT
 * SAID SO: the design's "Give a task" → "Start task", which opens the Bot's main chat and sends the
 * task, and Home's Send into a Bot's main chat.
 *
 * Opening a screen never acts on its own: this is only ever set by a press, just before it opens the
 * conversation. So the send is held in memory alone, never in the address: a reload, a link or the
 * back button sends nothing. The words are kept (`keepUnsent`), so a reload puts them back in the box
 * for the person to send, never sends them. And it is taken as it is read: the box that opens
 * takes it and sends it, and a box opened again (a remount, a second view) finds nothing to send.
 *
 * The box sends it through its own Send, so everything a Send does holds: the run is the browser's
 * own, with every tool it offers a Bot; a Bot still working parks it as queued; a card still needed
 * asks first; and a send refused puts the words back in the box for the person to send again. Files
 * go on the box's strip first and the message goes once they are uploaded; one the box refuses stays
 * there, with its reason, and nothing is sent. A box already holding a draft doesn't send over it:
 * the words go in the box ahead of the draft, for the person to send.
 */
export type SendOnOpen = { words: string; files: readonly File[] };

/** The person's own (`personalMemory`): the box that opens sends it as whoever is signed in. */
const waiting = personalMemory<SendOnOpen>("openbot:send-on-open:");

/** Send `words`, with `files`, in `conversationId` as its message box opens next, once. From a press. */
export function sendOnOpen(
  conversationId: string,
  words: string,
  files: readonly File[] = [],
): void {
  const trimmed = words.trim();
  if (trimmed || files.length > 0) {
    waiting.set(conversationId, { words: trimmed, files });
    /*
     * The words are kept in this browser from the press on (`keepUnsent`), not only in memory: a
     * reload before the conversation sends them (it sends once it has joined its thread) found
     * nothing, and the message was gone. Opened again, the conversation puts them back in its box
     * unless its thread has them.
     */
    if (trimmed) keepUnsent(conversationId, trimmed);
  } else waiting.delete(conversationId);
}

/** The message waiting to go as this conversation's box opens, taken: nobody finds it again. */
export function takeSendOnOpen(conversationId: string): SendOnOpen | undefined {
  const message = waiting.get(conversationId);
  waiting.delete(conversationId);
  return message;
}

/** For a press that opens a conversation and sends in it: `send(conversationId, words)`, then open it. */
export function useSendOnOpen(): (
  conversationId: string,
  words: string,
  files?: readonly File[],
) => void {
  return useCallback(sendOnOpen, []);
}

/**
 * TRY AGAIN ON A MESSAGE THAT WASN'T SENT: the conversation's box sends what it holds, through its
 * own Send. A message that never reached the server is taken off the screen and its words go back in
 * the box (`deliver` in channel-chat.tsx, `putBackUnsent`), so the box is the one place they are,
 * and Try again is its Send pressed for the person: once, with every check a Send makes, and the box
 * empties as it goes. As iMessage's Try Again on a message that didn't deliver
 * (support.apple.com/118433).
 */
const boxes = new Map<string, () => boolean>();

/**
 * The box of `conversationId` answers a Try again with `send` while it is open. `send` answers
 * whether it sent: false for a box with nothing in it, or one that can't send now.
 */
export function listenForSendAgain(
  conversationId: string,
  send: () => boolean,
): () => void {
  boxes.set(conversationId, send);
  return () => {
    if (boxes.get(conversationId) === send) boxes.delete(conversationId);
  };
}

/** Send what the box of `conversationId` holds, as its Send would. Answers whether it went. */
export function sendBoxAgain(conversationId: string): boolean {
  return boxes.get(conversationId)?.() ?? false;
}

/** Nothing waiting, as in a tab just opened (a reload). */
export function forgetSendOnOpen(): void {
  waiting.clear();
}
keptByThePage(forgetSendOnOpen);
