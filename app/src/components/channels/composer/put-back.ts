import { beginsWithWords } from "@openbot/shared/unsent-words";
import {
  isSegmentsEmpty,
  mergeAdjacentTextSegments,
  type Segment,
  segmentsToPlainText,
  text,
} from "prompt-area/helpers";
import {
  conversationDraftKey,
  readSavedDraft,
  savedDraftKey,
  writeSavedDraft,
} from "./saved-draft";

/*
 * A SEND THAT FAILED BEFORE THE SERVER HAD IT PUTS THE PERSON'S WORDS BACK IN THE BOX, ONE WAY, ON
 * EVERY SURFACE. Every box that sends (a Bot's main chat, Home, a group, a subthread, the dock's
 * answer) is a `Composer`, and its failed Send comes here. Claude keeps a message that wasn't sent
 * and offers Resend; Gemini's help says to submit the prompt again: either way the person's words
 * are never theirs to type twice.
 *
 * TO THE BOX THAT IS OPEN FOR IT NOW, NOT THE ONE THAT PRESSED SEND. The box can be drawn again
 * while the send is out: it opens again on its saved draft (`composerOpening`), or the screen around
 * it is drawn anew. The box that pressed Send is gone by the time the send fails, and its words went
 * with it: seen in real use, in WebKit, a main chat's send that nothing answered said it wasn't
 * sent over an empty box. So the words go to whichever box is open under the same saved draft, and
 * into that draft as well, so a box opened after this reads them.
 *
 * Ahead of anything typed since, never over it, and once: a box that already begins with them is
 * left as it is.
 */

/** The failed message's words ahead of what the box holds now, once. */
export function wordsAhead(failed: Segment[], now: Segment[]): Segment[] {
  if (isSegmentsEmpty(failed)) return now;
  if (isSegmentsEmpty(now)) return failed;
  if (beginsWithWords(segmentsToPlainText(now), segmentsToPlainText(failed)))
    return now;
  return mergeAdjacentTextSegments([...failed, text(" "), ...now]);
}

/**
 * Takes a failed send's words into a box. `sent`: what the box records of the send once its own save
 * has them (`recordPutBack`), and what settles the message's kept copy in the same step
 * (kept-first-message.ts, "A failed send's copy"); null when no request carried it.
 */
type TakeBack<Sent> = (failed: Segment[], sent: Sent | null) => void;

/** The box open under each saved draft, taking a failed send's words. */
const sendBoxes = new Map<string, TakeBack<never>>();

/** The box open under `savedKey` takes failed sends' words from here on, whoever sent them. */
export function listenForFailedSend<Sent>(
  savedKey: string,
  put: TakeBack<Sent>,
): () => void {
  const taking = put as TakeBack<never>;
  sendBoxes.set(savedKey, taking);
  return () => {
    if (sendBoxes.get(savedKey) === taking) sendBoxes.delete(savedKey);
  };
}

/**
 * Put a failed send's words back: in the box open under `savedKey`, or, when the box that sent them
 * has no saved draft or none is open, in that box (`here`). The saved draft is written too, so a box
 * opened after this reads them. Answers whether a box open under `savedKey` took them: otherwise the
 * box that sent them is the only one that may have, and, closed, nothing on the page holds them.
 */
export function putBackFailedSend<Sent>(
  savedKey: string | undefined,
  failed: Segment[],
  sent: Sent | null,
  here: TakeBack<Sent>,
): boolean {
  if (!savedKey) {
    here(failed, sent);
    return false;
  }
  if (!isSegmentsEmpty(failed)) {
    const typed = readSavedDraft(savedKey);
    const now = typed?.segments ?? [];
    const next = wordsAhead(failed, now);
    if (next !== now)
      writeSavedDraft(savedKey, {
        segments: next,
        staged: typed?.staged ?? [],
        heldFiles: typed?.heldFiles ?? 0,
        savedAt: Date.now(),
        ...(typed?.uploadGroup ? { uploadGroup: typed.uploadGroup } : {}),
      });
  }
  const open = sendBoxes.get(savedKey) as TakeBack<Sent> | undefined;
  (open ?? here)(failed, sent);
  return open !== undefined;
}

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
const openBoxes = new Map<string, (words: string, sentAs?: string) => void>();

/** The conversation's box on screen takes held words from here on. */
export function listenForHeldWords(
  conversationId: string,
  put: (words: string, sentAs?: string) => void,
): () => void {
  openBoxes.set(conversationId, put);
  return () => {
    if (openBoxes.get(conversationId) === put) openBoxes.delete(conversationId);
  };
}

/**
 * Put held words in the conversation's box on screen. False with none open: keep them another way.
 * `sentAs`: the id they went under, when a send had carried them.
 */
export function putHeldWordsInBox(
  conversationId: string,
  words: string,
  sentAs?: string,
): boolean {
  const put = openBoxes.get(conversationId);
  if (!put) return false;
  put(words, sentAs);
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
