import { type ReactNode, useSyncExternalStore } from "react";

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
  /**
   * Send an answer the card's own way: one of its values, or `other` with the person's words. A card
   * whose answer can fail on the way (a Bot's own wait, answered as the next run's `resume`) returns
   * its promise: the dock says the failure and offers the answers again, as the card itself did.
   */
  submit: (
    answer: { value: string } | { words: string },
  ) => void | Promise<void>;
  /**
   * What the card shows of what it asks beyond the request's own words, for the dock to show too: a
   * Bot's own wait names the call it is about and what it would be given ("Use shell", "Command: ls").
   */
  detail?: ReactNode;
};

const cards = new Map<string, LiveCard>();
const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
  version += 1;
  for (const listener of listeners) listener();
};

/** Whether a card waits under this key now, answerable. */
export function isCardLive(key: string | null | undefined): boolean {
  return key ? cards.has(key) : false;
}

/**
 * Whether any card drawn on this screen can take an answer now. Cards asked in one step are answered
 * one after another, so while one can, the others of its conversation wait their turn.
 */
export function useAnyCardLive(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => cards.size > 0,
    () => false,
  );
}

/** A number that changes whenever a card is offered or withdrawn: a render that reads `isCardLive` follows it. */
export function useLiveCardsVersion(): number {
  return useSyncExternalStore(
    subscribe,
    () => version,
    () => 0,
  );
}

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

/**
 * What a request's drawn card is offered under: the tool call it is about, or, for a Bot's own
 * interrupt that names no call, the interrupt's id (`bot-approval-notice.tsx` offers it so).
 */
export function liveCardKey(request: {
  toolCallId?: string | null;
  interruptId?: string | null;
  source: { kind: string };
}): string | null {
  return (
    request.toolCallId ??
    (request.source.kind === "interrupt" ? (request.interruptId ?? null) : null)
  );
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
