import type { Attachment } from "@copilotkit/react-core/v2";
import { sessionStore } from "@openbot/shared/browser-storage";
import {
  readSavedDraft,
  readTabDraft,
  type SavedDraft,
  savedDraftKey,
  toSavedStagedFile,
  writeSavedDraft,
  writeTabDraft,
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
 * A message is drawn as sent, with "Thinking" under it, the moment Send is pressed, and the box
 * empties. The page sends it only once the conversation has joined its thread and read its history
 * (`deliver` waits for the join), a second or more on a long conversation, and the run's request is
 * then on its way. A page reloaded, closed or put away in that moment lost the message: never stored,
 * the Bot never asked, the box empty. Found in the end-to-end run on staging, where a message sent as
 * a conversation opened was gone after a reload a second later.
 *
 * So every message is kept here from the moment it is drawn until the run that answers it has started
 * on the server (`forgetUnsent`). Opened again after a page that never got that far, the conversation
 * reads its thread, and only if the message is not in it are its words put back in the message box,
 * with the conversation saying it wasn't sent (`putBackUnsent`), for the person to send. It is never
 * lost, and never sent again by itself.
 *
 * DECIDED BY THE MESSAGE'S ID, NEVER BY ITS WORDS. The server keeps the id the browser gives a
 * person's message (checked on staging: the thread read returns the id the run sent), as the AI SDK
 * keys a restored message by its id (ai-sdk.dev, troubleshooting/repeated-assistant-messages). Decided
 * by its words, a short message ("ok", "yes", "continue") the thread already held, or held inside a
 * longer one ("look"), was taken as delivered and lost on the reload it was kept for.
 *
 * KEPT IN THIS TAB ONLY (`sessionStorage`), which a reload keeps. Kept where every tab reads it, a
 * second tab opening the conversation while the first was still joining found the copy and said the
 * message wasn't sent, while it was on its way.
 */
function unsentKey(channelId: string): string | undefined {
  return savedDraftKey(`unsent:${channelId}`);
}

/** Where the id of the kept message is, beside it. */
function unsentIdKey(channelId: string): string | undefined {
  return savedDraftKey(`unsent-id:${channelId}`);
}

/**
 * Keep a message until the server has it. Replaces the one kept before: one turn goes at a time.
 * `messageId`: the id it is sent under; absent before it has one (handed to a conversation still
 * opening), when no request has carried it yet.
 */
export function keepUnsent(
  channelId: string,
  text: string,
  attachments: readonly Attachment[] = [],
  messageId?: string,
): void {
  sendingHere.add(channelId);
  const key = unsentKey(channelId);
  const idKey = unsentIdKey(channelId);
  if (!key || !idKey) return;
  const now = Date.now();
  writeTabDraft(key, {
    segments: text ? [{ type: "text", text }] : [],
    staged: attachments.flatMap((attachment) => {
      const file = toSavedStagedFile(attachment, now);
      return file ? [file] : [];
    }),
    heldFiles: 0,
    savedAt: now,
  });
  try {
    if (messageId) sessionStore().setItem(idKey, messageId);
    else sessionStore().removeItem(idKey);
  } catch {
    /* Without storage the message is kept as long as the page. */
  }
}

/** The id the kept message was sent under, if it got one. */
function keptUnsentId(channelId: string): string | null {
  const idKey = unsentIdKey(channelId);
  if (!idKey) return null;
  try {
    return sessionStore().getItem(idKey);
  } catch {
    return null;
  }
}

/** A kept message whose words this page handed back to the box, not yet said as not sent elsewhere. */
function handedBackKey(channelId: string): string | undefined {
  return savedDraftKey(`unsent-back:${channelId}`);
}

/** The server has the message (its run started), or it waits in the queue, which keeps it itself. */
export function forgetUnsent(channelId: string): void {
  for (const key of [unsentKey(channelId), handedBackKey(channelId)])
    if (key) writeTabDraft(key, undefined);
  const idKey = unsentIdKey(channelId);
  const boxed = boxedKey(channelId);
  try {
    if (idKey) sessionStore().removeItem(idKey);
    if (boxed) sessionStore().removeItem(boxed);
  } catch {
    /* Nothing was kept. */
  }
}

/**
 * WHAT A FAILED SEND WITH NO BOX OF ITS OWN PUT IN THE BOX, RECORDED UNDER THE MESSAGE'S ID
 * (`putInBox`). A page that goes away while the run's request is out sees that request fail, though
 * the server may have the message: its words went in the box, and the next page showed the message,
 * its answer, and the same words ready to send twice (CI on #4776; a starter and a Bot's button go the
 * same way). So the next page takes them out again (`takeBackDelivered`), only when this record says
 * that message put them there and the thread has it under its id: never by the words alone, which
 * the person may have typed themselves. In this tab only, as the kept copy is.
 */
type Boxed = { id: string; words: string; files: string[] };

function boxedKey(channelId: string): string | undefined {
  return savedDraftKey(`unsent-boxed:${channelId}`);
}

function readBoxed(channelId: string): Boxed | null {
  const key = boxedKey(channelId);
  if (!key) return null;
  try {
    const raw = sessionStore().getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "id" in parsed &&
      typeof parsed.id === "string" &&
      "words" in parsed &&
      typeof parsed.words === "string" &&
      "files" in parsed &&
      Array.isArray(parsed.files) &&
      parsed.files.every((file) => typeof file === "string")
    )
      return { id: parsed.id, words: parsed.words, files: parsed.files };
    return null;
  } catch {
    return null;
  }
}

function writeBoxed(channelId: string, boxed: Boxed | null): void {
  const key = boxedKey(channelId);
  if (!key) return;
  try {
    if (boxed) sessionStore().setItem(key, JSON.stringify(boxed));
    else sessionStore().removeItem(key);
  } catch {
    /* Without storage the record lasts as long as the page, as the kept copy does. */
  }
}

/**
 * The box's segments without `words` at their start, as `putInBox` put them there: alone, or ahead of
 * what was typed a blank line apart. Null when they are not there as put: edited, or never there.
 */
function withoutLeading(
  segments: SavedDraft["segments"],
  words: string,
): SavedDraft["segments"] | null {
  const [first, ...rest] = segments;
  if (!words) return segments;
  if (first?.type !== "text" || !first.text.startsWith(words))
    return null;
  const after = first.text.slice(words.length);
  if (after === "") {
    if (rest.length === 0) return [];
    const next = rest[0];
    if (next?.type === "text" && next.text.startsWith("\n\n")) {
      const left = next.text.slice(2);
      return left ? [{ ...next, text: left }, ...rest.slice(1)] : rest.slice(1);
    }
    return null;
  }
  if (!after.startsWith("\n\n")) return null;
  const left = after.slice(2);
  return left ? [{ ...first, text: left }, ...rest] : rest;
}

/**
 * Settle what an earlier page's failed send put in the box (`putInBox`), once the thread has been
 * read: `inThread`, the ids of its messages. The server has that message after all, so its words come
 * out of the box again, with nothing said, unless the person has changed them since, when the box is
 * theirs and is left alone. Answers whether the box changed, so it reads the draft again. The record
 * goes either way: decided.
 */
export function takeBackDelivered(
  channelId: string,
  inThread: ReadonlySet<string>,
): boolean {
  if (sendingHere.has(channelId)) return false;
  const boxed = readBoxed(channelId);
  if (!boxed) return false;
  writeBoxed(channelId, null);
  if (!inThread.has(boxed.id)) return false;
  const draftKey = draftKeyOf(channelId);
  if (!draftKey) return false;
  const typed = readSavedDraft(draftKey);
  if (!typed) return false;
  const segments = withoutLeading(typed.segments, boxed.words);
  const staged = typed.staged.slice(0, boxed.files.length);
  if (
    !segments ||
    staged.length !== boxed.files.length ||
    staged.some((file, at) => file.attachmentId !== boxed.files[at])
  )
    return false;
  const rest = typed.staged.slice(boxed.files.length);
  writeSavedDraft(
    draftKey,
    segments.length === 0 && rest.length === 0
      ? undefined
      : { ...typed, segments, staged: rest, savedAt: Date.now() },
  );
  return true;
}

/**
 * The send failed and its words went back in the box, which keeps them. Kept a little longer as
 * handed back: a page gone before it could say so (reloaded while the run's request was on its way)
 * leaves the next one to say the message wasn't sent, if the words are still in the box. The id stays
 * beside it: the request may have reached the server before the page went.
 */
export function handBackUnsent(channelId: string): void {
  const key = unsentKey(channelId);
  const back = handedBackKey(channelId);
  if (!key || !back) return;
  const kept = readTabDraft(key);
  writeTabDraft(key, undefined);
  writeTabDraft(back, kept);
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

/** Whether the box's draft begins with `words`, as a send handed back puts them (ahead of the rest). */
function boxBeginsWith(typed: SavedDraft | undefined, words: string) {
  if (!typed || !words) return false;
  const inBox = wordsKept(typed);
  return (
    inBox === words ||
    inBox.startsWith(`${words} `) ||
    inBox.startsWith(`${words}\n`)
  );
}

/**
 * Settle a message an earlier page kept and never saw leave, once the conversation's thread has been
 * read. `inThread`: the ids of the messages in the thread. A message whose id is there reached the
 * server, and the kept copy is let go. Otherwise its words go back in the conversation's box, ahead
 * of anything the person has typed there since. Answers "put back" when they were, so the box reads
 * them; "in the box" when the page before handed them back there already; either way the
 * conversation says the message wasn't sent. Null when there is nothing to say. The kept copy is let
 * go only once this is decided. `id` is the id it was sent under, for Try again to send it under
 * again, so the server can tell a second copy of it.
 */
export function putBackUnsent(
  channelId: string,
  inThread: ReadonlySet<string>,
): { said: "put back" | "in the box"; id: string | null } | null {
  if (sendingHere.has(channelId)) return null;
  const key = unsentKey(channelId);
  const back = handedBackKey(channelId);
  const draftKey = draftKeyOf(channelId);
  if (!key || !back || !draftKey) return null;
  const kept = readTabDraft(key);
  const handedBack = readTabDraft(back);
  const message = kept ?? handedBack;
  if (!message) return null;
  const id = keptUnsentId(channelId);
  const words = wordsKept(message);
  const typed = readSavedDraft(draftKey);
  const decided: "put back" | "in the box" | null =
    // The server has it: nothing to say. No id: it never had one, so no request ever carried it.
    id !== null && inThread.has(id)
      ? null
      : !words && message.staged.length === 0
        ? null
        : kept
          ? "put back"
          : // Handed back: still at the start of the box, or taken out by the person, theirs to drop.
            boxBeginsWith(typed, words)
            ? "in the box"
            : null;
  if (decided === "put back" && kept)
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
  // Decided, and the words are in the box if they are owed there: the kept copy goes now.
  forgetUnsent(channelId);
  return decided === null ? null : { said: decided, id };
}

/**
 * Put a message's words in the conversation's box, ahead of anything typed there, a line apart: a
 * send with no box of its own (a starter, a button a Bot drew, a conversation's first message) that
 * failed is never lost, and Try again sends it from the box, as it sends one typed there. Nothing when
 * they are at the start of the box already. Answers whether they went in, so the box reads them.
 * `id`: the id the message went under, if it went: what went in is recorded under it, for the next
 * page to take out again if the server had the message after all (`takeBackDelivered`).
 */
export function putInBox(
  channelId: string,
  text: string,
  attachments: readonly Attachment[] = [],
  id?: string,
): boolean {
  const draftKey = draftKeyOf(channelId);
  const words = text.trim();
  if (!draftKey || (!words && attachments.length === 0)) return false;
  const typed = readSavedDraft(draftKey);
  if (words && boxBeginsWith(typed, words)) return false;
  const now = Date.now();
  const staged = attachments.flatMap((attachment) => {
    const file = toSavedStagedFile(attachment, now);
    return file ? [file] : [];
  });
  const segments = words ? [{ type: "text" as const, text: words }] : [];
  writeSavedDraft(
    draftKey,
    typed
      ? {
          ...typed,
          segments: [
            ...segments,
            ...(typed.segments.length > 0
              ? [{ type: "text" as const, text: "\n\n" }, ...typed.segments]
              : []),
          ],
          staged: [...staged, ...typed.staged],
          savedAt: now,
        }
      : { segments, staged, heldFiles: 0, savedAt: now },
  );
  if (id)
    writeBoxed(channelId, {
      id,
      words,
      files: staged.map((file) => file.attachmentId),
    });
  return true;
}

/** For a test: forget which first messages this page is sending, as a new page would. */
export function forgetSendingHere(): void {
  sendingHere.clear();
}
keptByThePage(forgetSendingHere);
