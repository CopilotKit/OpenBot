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
