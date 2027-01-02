/**
 * A MESSAGE THE SERVER HELD FOR A REQUEST, NOT SENT (the design's R50), on the phone.
 *
 * While a Bot waits on the person here (a question, an approval, a connected Bot's own interrupt), a message that only
 * agrees ("yes", "ok", "yes please": src/shared-copy/affirmation-words.ts) is held by the server: it posts nothing,
 * starts no run, closes nothing, and answers the send with `heldFor`, because the phone names `request-held`
 * (src/release.ts). The conversation screen keeps the words in the box and tells the dock, which brings that request
 * forward, selected and open, and says to a screen reader that it still waits, every time, the same words or not.
 * Only the card's own control answers or grants.
 *
 * The answer to a send is read by the web app's rule (../shared-copy/held-for.ts, written from shared/).
 */
import type { HeldFor } from "../shared-copy/held-for";

export { type HeldFor, heldForSent } from "../shared-copy/held-for";

type Listener = (held: HeldFor) => void;
const listeners = new Map<string, Set<Listener>>();

/** The conversation screen says a message there was held for `held`: its dock brings the request forward. */
export function bringHeldForward(conversationId: string, held: HeldFor): void {
  for (const listener of listeners.get(conversationId) ?? []) listener(held);
}

/** The dock of a conversation hears each message held there. Returns how to stop. */
export function onHeldHere(
  conversationId: string,
  listener: Listener,
): () => void {
  const here = listeners.get(conversationId) ?? new Set<Listener>();
  here.add(listener);
  listeners.set(conversationId, here);
  return () => {
    here.delete(listener);
    if (here.size === 0) listeners.delete(conversationId);
  };
}
