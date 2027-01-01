import type { Attachment } from "@copilotkit/react-core/v2";
import {
  readSavedDraft,
  savedDraftKey,
  toSavedStagedFile,
  writeSavedDraft,
} from "./saved-draft";
import { keptByThePage } from "@/lib/page-memory";

/**
 * A NEW CONVERSATION'S FIRST MESSAGE, KEPT IN THIS BROWSER UNTIL THE SERVER HAS IT.
 *
 * A conversation started from home, a new conversation or a suggestion opens with its first message
 * already showing, and the page sends it a moment later (`ChannelChat`). A page closed, reloaded or
 * killed in that moment never sent it: the conversation was made, and opened again empty, with the
 * words gone. So the message is kept here from the moment its conversation exists until the server
 * has started the run that answers it. Opened again after a page that never got that far, the
 * conversation reads its thread, and only if the server never got the message does it put the words
 * and files back in its message box (`putBackFirstMessage`), for the person to send. They are never
 * sent again by themselves.
 *
 * Kept as a saved draft of its own (`saved-draft.ts`), under the person and the organization, so it
 * is somebody's, and is forgotten after as long as any draft.
 */

/** Where a conversation's kept first message is, beside its own draft. */
function keptKey(channelId: string): string | undefined {
  return savedDraftKey(`first:${channelId}`);
}

/** The conversation's own draft: what its message box reads as it opens. */
function draftKeyOf(channelId: string): string | undefined {
  return savedDraftKey(`conversation:${channelId}`);
}

/**
 * The conversations whose first message this page is sending itself. Never put back here: this
 * page holds the message, and its own send decides what becomes of it.
 */
const sendingHere = new Set<string>();

/** Keep a new conversation's first message until the server has it. */
export function keepFirstMessage(
  channelId: string,
  text: string,
  attachments: readonly Attachment[] = [],
): void {
  sendingHere.add(channelId);
  const key = keptKey(channelId);
  if (!key) return;
  const now = Date.now();
  writeSavedDraft(key, {
    segments: text ? [{ type: "text", text }] : [],
    staged: attachments.flatMap((attachment) => {
      const file = toSavedStagedFile(attachment, now);
      return file ? [file] : [];
    }),
    heldFiles: 0,
    savedAt: now,
  });
}

/** The server has the first message: nothing is left to put back. */
export function forgetFirstMessage(channelId: string): void {
  const key = keptKey(channelId);
  if (key) writeSavedDraft(key, undefined);
}

/**
 * Settle a first message an earlier page kept, once the conversation's thread has been read.
 * `delivered`: the thread shows the server got it (a message of the person's, or a run), and the
 * kept copy is let go. Otherwise it is put back as the conversation's own draft, unless the person
 * has typed one there since. Answers whether it was put back, so the message box can read it.
 */
export function putBackFirstMessage(
  channelId: string,
  delivered: boolean,
): boolean {
  if (sendingHere.has(channelId)) return false;
  const key = keptKey(channelId);
  const draftKey = draftKeyOf(channelId);
  if (!key || !draftKey) return false;
  const kept = readSavedDraft(key);
  if (!kept) return false;
  writeSavedDraft(key, undefined);
  if (delivered || readSavedDraft(draftKey)) return false;
  writeSavedDraft(draftKey, { ...kept, savedAt: Date.now() });
  return true;
}

/**
 * EVERY MESSAGE, NOT ONLY A NEW CONVERSATION'S FIRST, IS KEPT IN THIS BROWSER UNTIL THE SERVER HAS IT.
 *
 * FOUND IN THE END-TO-END RUN ON STAGING (1.5, builds 270 to 275, every run): a message sent from
 * Home into a Bot's main chat was drawn as sent, with "Thinking" under it, at once. The page sends it
 * only once the chat has joined its thread and read its history, a second or more later (`deliver`
 * waits for the join). The page was reloaded inside that second, and the message was gone: never
 * stored, the Bot never asked, the box empty. The same holds for every send a page makes as it
 * opens a conversation (Home, Start task, a new subthread's first message, @ Work with) and for a
 * message typed in a chat whose join is slow, and for a tab closed or a phone locked in that moment.
 *
 * So every message is kept here from the moment it is drawn (or handed to the conversation it opens)
 * until the run that answers it has started on the server (`forgetUnsent`). Opened again after a page
 * that never got that far, the conversation reads its thread, and only if the message is not in it
 * are its words put back in the message box, with the conversation saying it wasn't sent
 * (`putBackUnsent`), for the person to send. As Claude and ChatGPT keep a prompt that never went: it
 * is never lost, and never sent again by itself.
 */
function unsentKey(channelId: string): string | undefined {
  return savedDraftKey(`unsent:${channelId}`);
}

/** Keep a message until the server has it. Replaces the one kept before: one turn goes at a time. */
export function keepUnsent(
  channelId: string,
  text: string,
  attachments: readonly Attachment[] = [],
): void {
  sendingHere.add(channelId);
  const key = unsentKey(channelId);
  if (!key) return;
  const now = Date.now();
  writeSavedDraft(key, {
    segments: text ? [{ type: "text", text }] : [],
    staged: attachments.flatMap((attachment) => {
      const file = toSavedStagedFile(attachment, now);
      return file ? [file] : [];
    }),
    heldFiles: 0,
    savedAt: now,
  });
}

/**
 * The server has the message (its run started), or the words are back in the box, which keeps them
 * itself: nothing is left to put back.
 */
export function forgetUnsent(channelId: string): void {
  const key = unsentKey(channelId);
  if (key) writeSavedDraft(key, undefined);
}

/** The words a kept message carries. */
function wordsKept(kept: { segments: { type: string; text?: string }[] }) {
  return kept.segments
    .flatMap((segment) =>
      segment.type === "text" && segment.text ? [segment.text] : [],
    )
    .join("")
    .trim();
}

/**
 * Settle a message an earlier page kept and never saw leave, once the conversation's thread has been
 * read. `said`: the words of the person's messages in the thread. A message whose words are there
 * reached the server, and the kept copy is let go. Otherwise its words go back in the conversation's
 * box, ahead of anything the person has typed there since. Answers whether they were put back, so the
 * box reads them and the conversation says the message wasn't sent.
 */
export function putBackUnsent(
  channelId: string,
  said: readonly string[],
): boolean {
  if (sendingHere.has(channelId)) return false;
  const key = unsentKey(channelId);
  const draftKey = draftKeyOf(channelId);
  if (!key || !draftKey) return false;
  const kept = readSavedDraft(key);
  if (!kept) return false;
  writeSavedDraft(key, undefined);
  const words = wordsKept(kept);
  if (
    words &&
    said.some((text) => text.trim() === words || text.includes(words))
  )
    return false;
  if (!words && kept.staged.length === 0) return false;
  const typed = readSavedDraft(draftKey);
  // Already back in the box (a send refused, or a box that held a draft took them unsent).
  if (typed && words && wordsKept(typed).includes(words)) return false;
  writeSavedDraft(
    draftKey,
    typed
      ? {
          ...typed,
          // The unsent words first, then what was typed since, a line apart.
          segments: [
            ...kept.segments,
            ...(typed.segments.length > 0
              ? [{ type: "text" as const, text: "\n\n" }, ...typed.segments]
              : []),
          ],
          staged: [...kept.staged, ...typed.staged],
          savedAt: Date.now(),
        }
      : { ...kept, savedAt: Date.now() },
  );
  return true;
}

/** For a test: forget which first messages this page is sending, as a new page would. */
export function forgetSendingHere(): void {
  sendingHere.clear();
}
keptByThePage(forgetSendingHere);
