/**
 * WHY A HELD "YES" DIDN'T GO, SAID WHERE A SIGHTED PERSON LOOKS (the design's R50), on the phone. A message that only
 * agrees, sent while a request waits, is held (./held-for.ts): the request comes forward and the words stay in the
 * box. A screen reader hears why (the dock's announcement); a sighted person saw nothing happen. So the box says it
 * too, in a line at its top drawn as the scope line is, in the design's own words for a bare "yes" (`heldHint`, one
 * copy with the web app's). The box names it as its accessibility hint; the line is never a live region, so nothing
 * is said twice.
 *
 * It goes when the person edits the box, when the request is answered or ends (it leaves the list), when it is saved
 * for Later (it is no longer the card above), in another conversation, and when a message goes.
 */
import { heldHint } from "../shared-copy/affirmation-words";

/** The request a message here was held for, while the line shows. */
export type HeldHere = { conversationId: string; requestId: string } | null;

/** A request as the dock lists it, as far as the line needs. */
type Listed = {
  id: string;
  kind: string;
  state: string;
  later: unknown;
};

/** The line's words, for the request a message was held for while it still waits here; null when nothing shows. */
export function heldHintOf(
  held: HeldHere,
  conversationId: string,
  requests: readonly Listed[],
): string | null {
  if (!held || held.conversationId !== conversationId) return null;
  const request = requests.find(
    (one) =>
      one.id === held.requestId && one.state === "open" && one.later === null,
  );
  return request ? heldHint(request.kind) : null;
}

/** What the message box takes from the line: the same words, as what a screen reader says after the box's name. */
export function boxHintOf(words: string | null): {
  accessibilityHint?: string;
} {
  return words ? { accessibilityHint: words } : {};
}
