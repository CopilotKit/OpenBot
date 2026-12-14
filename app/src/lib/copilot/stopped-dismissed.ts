import { localStore } from "@openbot/shared/browser-storage";
import { useCallback, useEffect, useState } from "react";

/**
 * Whether the person dismissed the notice under a conversation's last turn, kept per conversation
 * in this browser.
 *
 * FOUND IN A USER STUDY ON OPENBOT CLOUD, 2026-12-01. A turn was interrupted, the person tried to
 * dismiss the notice under it, and it would not go. It had nothing to dismiss it with, and a notice
 * hidden on screen alone would come back anyway: opening the conversation again replays how its
 * last run ended (`followLastRun`), and the notice is said again.
 *
 * So the dismissal is kept against the turn it was about: the id of the person's message that
 * started it. A reload, or a refresh of the conversation, finds the same message last and keeps the
 * notice down. The next turn starts from a new message, so its notice is shown, and the person can
 * always carry on by typing: dismissing hides the notice, nothing else.
 *
 * In `localStorage`, so another tab and OpenBot Desktop's window, which load the same page, keep it
 * too. Storage that can't be read or written (a private window, a full disk) only means the notice
 * is shown again next time.
 */
const KEY = "openbot:stopped-turn-dismissed:";

function read(conversationId: string): string | null {
  try {
    return localStore().getItem(KEY + conversationId);
  } catch {
    return null;
  }
}

function write(conversationId: string, turn: string): void {
  try {
    localStore().setItem(KEY + conversationId, turn);
  } catch {
    // Kept on screen for now; shown again next time.
  }
}

/** The turn a conversation's notice is about, as the transcript shows it: its last ask. */
export function lastAsk(
  messages: readonly { id: string; role: string }[],
): string | null {
  return messages.findLast((message) => message.role === "user")?.id ?? null;
}

/**
 * Whether the notice under `turn` in this conversation was dismissed, and how to dismiss it. A
 * conversation with no ask yet has nothing to key a dismissal to, so it stays on screen only.
 */
export function useStoppedTurnDismissal(
  conversationId: string,
  turn: string | null,
): { dismissed: boolean; dismiss: () => void } {
  const [kept, setKept] = useState(() => read(conversationId));
  const [here, setHere] = useState<string | null>(null);
  useEffect(() => {
    setKept(read(conversationId));
    setHere(null);
  }, [conversationId]);
  const dismiss = useCallback(() => {
    const at = turn ?? "";
    setHere(at);
    if (turn === null) return;
    write(conversationId, turn);
    setKept(turn);
  }, [conversationId, turn]);
  const at = turn ?? "";
  return {
    dismissed: here === at || (turn !== null && kept === turn),
    dismiss,
  };
}
