import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
} from "react";

/**
 * The notice row a stopped or refused turn draws its sentence in (`Stopped` in chat-transcript.tsx),
 * as what is drawn under it (`stoppedNotice`) sees it.
 *
 * A card that says the same thing better takes the row's place: the stopped AI connection's card
 * says the server's sentence with its title, its icon and the way on, so the row's copy of the same
 * sentence above it would be said twice. It takes the place only while it is drawn, and only when
 * the server's state is what ended the turn: the row's very sentence (`said`), or the same trouble by
 * the kind the server gave the failure (`kind`, lib/ai-connection/refusal-of.ts). An unrelated failure
 * keeps its row, with the card under it.
 *
 * NOTHING THE ROW OFFERED IS LOST: the card draws the row's line, which carries the provider's own
 * words, and its way on (`ways`).
 */
export type StoppedRowSlot = {
  /** The sentence the row says: the refusal's or the failure's own words. */
  said: string;
  /** What the server calls the refusal that ended the turn (`RunFailure.refusalKind`). */
  kind?: string;
  /** The row's line as it draws it: the sentence, or when the turn goes on by itself. */
  line: ReactNode;
  /** What the Bot itself said, behind "Details", where it said something. */
  details: ReactNode;
  /** The turn's own way on: Continue, or Stop for a turn that goes on by itself. Null for none. */
  ways: ReactNode;
  /** Hide the row (true) while a card says its sentence, or give it back (false). */
  take: (taken: boolean) => void;
  /** Puts the stopped turn down, where the row offered that (Dismiss). */
  onDismiss?: () => void;
};

export const StoppedRowContext = createContext<StoppedRowSlot | null>(null);

/** The row a card is drawn under, or null outside one. */
export function useStoppedRow(): StoppedRowSlot | null {
  return useContext(StoppedRowContext);
}

/**
 * Take the row's place while `takes` is true. Before paint, so the row and the card are never drawn
 * together in one frame; given back when the card goes.
 */
export function useTakeStoppedRow(takes: boolean): void {
  const take = useContext(StoppedRowContext)?.take;
  useLayoutEffect(() => {
    if (!take || !takes) return;
    take(true);
    return () => take(false);
  }, [take, takes]);
}
