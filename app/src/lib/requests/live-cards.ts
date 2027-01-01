import { useSyncExternalStore } from "react";

/**
 * THE CARDS A BOT DREW IN A CONVERSATION THAT WAIT ON THE PERSON NOW, BY THEIR TOOL CALL, so the
 * decision dock answers them where it shows them.
 *
 * A card a Bot draws (a choice, an approval card) is answered by the browser: its answer is the tool
 * call's result, which goes back in the conversation's next run. The server lists it as a request
 * answered in its conversation (`answeredIn: conversation`) and can't take the answer itself. So the
 * card, while it is drawn and waiting, says here what it offers and how it is answered, and the dock
 * offers the same answers and sends them the card's own way: one answer, the same result, whichever
 * of the two the person pressed.
 *
 * Only a card whose conversation is on screen is here: a card in another conversation has no way to
 * be answered from this one, and the dock takes the person to it instead.
 */
export type LiveCard = {
  /** The answers the card offers, in its order: `value` is what it sends, `label` what it says. */
  options: readonly { value: string; label: string }[];
  /** Whether it takes the person's own words instead of one of its answers. */
  takesWords: boolean;
  /** Send an answer the card's own way: one of its values, or `other` with the person's words. */
  submit: (answer: { value: string } | { words: string }) => void;
};

const cards = new Map<string, LiveCard>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

/** Say a card waits, drawn and answerable; the returned function says it no longer does. */
export function offerCard(toolCallId: string, card: LiveCard): () => void {
  cards.set(toolCallId, card);
  changed();
  return () => {
    if (cards.get(toolCallId) !== card) return;
    cards.delete(toolCallId);
    changed();
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The card drawn for this tool call that waits now, or undefined. */
export function useLiveCard(
  toolCallId: string | null | undefined,
): LiveCard | undefined {
  return useSyncExternalStore(
    subscribe,
    () => (toolCallId ? cards.get(toolCallId) : undefined),
    () => undefined,
  );
}
