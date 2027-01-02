import { segmentsToPlainText } from "prompt-area/helpers";
import {
  conversationDraftKey,
  readSavedDraft,
  savedDraftKey,
  writeSavedDraft,
} from "./saved-draft";

/**
 * WORDS THE PERSON SENT, BACK IN THE MESSAGE BOX FOR EDITING: the Cancel of "Which task?".
 *
 * The person's words fitted more than one task and the Bot asked which they meant; nothing was sent to
 * any task. Cancel puts the question down, and the words go back in the conversation's box, ahead of
 * anything typed there since, as the design's "Cancel selection" keeps the instruction for editing.
 * Only the tab that pressed Cancel does this: the words are the person's draft on this screen, never
 * typed into another device's box.
 *
 * The box is told to open again (`listenForPutBack`), as a reload that puts unsent words back does
 * (`putBackUnsent`), so it shows them at once.
 */
const boxes = new Map<string, () => void>();

/** The conversation's box opens again, with what is kept for it, when words are put back. */
export function listenForPutBack(
  conversationId: string,
  reopen: () => void,
): () => void {
  boxes.set(conversationId, reopen);
  return () => {
    if (boxes.get(conversationId) === reopen) boxes.delete(conversationId);
  };
}

/**
 * WORDS HELD FOR A REQUEST, BACK IN THE BOX THAT IS OPEN (`holdsForRequest`, conversation-view.tsx): a
 * queued "yes" held as the Bot's turn ended goes back in the box on screen, ahead of anything typed
 * there since, as a failed send's words come back. Straight to the box, not through its saved draft:
 * while the conversation's first message is kept until the server has it, the saved draft holds that
 * copy, and the held words came back with the first message after them (found by
 * app/tests/dock-control-browser.test.tsx).
 */
const openBoxes = new Map<string, (words: string) => void>();

/** The conversation's box on screen takes held words from here on. */
export function listenForHeldWords(
  conversationId: string,
  put: (words: string) => void,
): () => void {
  openBoxes.set(conversationId, put);
  return () => {
    if (openBoxes.get(conversationId) === put) openBoxes.delete(conversationId);
  };
}

/** Put held words in the conversation's box on screen. False with none open: keep them another way. */
export function putHeldWordsInBox(
  conversationId: string,
  words: string,
): boolean {
  const put = openBoxes.get(conversationId);
  if (!put) return false;
  put(words);
  return true;
}

/** The conversation's box opens again, to show what was just kept for it (`putInBox`). */
export function reopenBox(conversationId: string): void {
  boxes.get(conversationId)?.();
}

/** Put `words` back in the conversation's box, ahead of its draft. False when nothing could be kept. */
export function putWordsBack(conversationId: string, words: string): boolean {
  const trimmed = words.trim();
  const key = savedDraftKey(conversationDraftKey(conversationId));
  if (!trimmed || !key) return false;
  const typed = readSavedDraft(key);
  const already = typed ? segmentsToPlainText(typed.segments) : undefined;
  // Already in the box (a second Cancel, or the person typed them again): nothing to add.
  if (already?.includes(trimmed)) {
    boxes.get(conversationId)?.();
    return true;
  }
  writeSavedDraft(key, {
    segments: [
      { type: "text", text: trimmed },
      ...(typed && typed.segments.length > 0
        ? [{ type: "text" as const, text: "\n\n" }, ...typed.segments]
        : []),
    ],
    staged: typed?.staged ?? [],
    heldFiles: typed?.heldFiles ?? 0,
    savedAt: Date.now(),
  });
  boxes.get(conversationId)?.();
  return true;
}
