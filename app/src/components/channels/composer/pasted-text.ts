import type { Attachment } from "@copilotkit/react-core/v2";
import {
  type AttachmentLimits,
  MAX_ATTACHMENTS_PER_MESSAGE,
  mayBeTruncatedForModel,
} from "@/lib/channels/attachments";

/**
 * A LONG PASTE BECOMES AN ATTACHMENT ON THE COMPOSER, AS THE LEADING ASSISTANTS DO IT.
 *
 * Pasting a log or a document into the box used to type all of it, so the box filled with text and
 * the message did too. Claude.ai and the Claude apps turn a long paste into a "Pasted text" card;
 * ChatGPT turns a paste over 10,000 characters into an attachment, with "Show in text field" to put
 * it back (help.openai.com, ChatGPT release notes, 2026-08-04); Claude Code collapses one into a
 * `[Pasted text #1 +N lines]` placeholder. The model reads the whole text in every case.
 *
 * Here the paste becomes a text file on the strip, by the same door a picked file takes, so it is
 * screened, counted, uploaded, removed and sent like any other file, and the Bot reads it as it
 * reads any text file. Pressing the tile puts the text back in the box to edit, as ChatGPT's "Show
 * in text field" does.
 */

/**
 * The length at which a paste becomes an attachment: Claude.ai's, measured at 3,863 characters
 * (scrapbox.io/evergreens, "Claudeに長文を貼り付けると、pasted textとなる現象の調査"). ChatGPT's is
 * 10,000; Claude Code's is a few hundred. A short snippet stays in the box, where it is read in
 * place.
 */
export const PASTE_ATTACH_CHARACTERS = 4_000;

/** What a paste's file is called on the strip and in the sent message: "Pasted text", numbered after the first. */
export function pastedTextName(index: number): string {
  return index <= 1 ? "Pasted text.txt" : `Pasted text ${index}.txt`;
}

const PASTED_TEXT_NAME = /^Pasted text(?: \d+)?\.txt$/;

/**
 * Whether a paste of `text` becomes an attachment instead of being typed.
 *
 * Only where it can be one in full, and only where the Bot then reads all of it. Anything else is
 * typed as before:
 *  - a box that takes no files (a group conversation, Routines, a conversation that is over);
 *  - a strip already at the per-message cap, which would refuse it;
 *  - text larger than this OpenBot takes as a file;
 *  - text longer than the Bot is shown of a file, unless this OpenBot's Bots read a file to its end.
 *    Typed, the whole of it reaches the Bot; as a file, only the start would.
 */
export function attachesPaste(input: {
  text: string;
  canAttach: boolean;
  /** Files on the strip and in the queue, which the per-message cap counts. */
  alreadyStaged: number;
  limits: AttachmentLimits;
  /** This OpenBot's Bots read the whole of a large text file. */
  readsWhole: boolean;
}): boolean {
  const { text } = input;
  if (!input.canAttach || text.length < PASTE_ATTACH_CHARACTERS) return false;
  // Whitespace alone is nothing to attach.
  if (text.trim().length === 0) return false;
  if (input.alreadyStaged >= MAX_ATTACHMENTS_PER_MESSAGE) return false;
  const bytes = new TextEncoder().encode(text).byteLength;
  if (bytes > input.limits.fileBytes) return false;
  if (!input.readsWhole && mayBeTruncatedForModel(bytes)) return false;
  return true;
}

/** The text of a paste, as the file the strip and the Bot get. */
export function pastedTextFile(text: string, index: number): File {
  const file = new File([text], pastedTextName(index), {
    type: "text/plain",
  });
  pastedTexts.set(file, text);
  return file;
}

/**
 * The text each paste's file was made from, so the tile can put it back without reading the file.
 * Keyed by the `File`, which the attachment carries on its metadata once uploaded or held.
 */
const pastedTexts = new WeakMap<File, string>();

/** The paste a file was made from, if it was made from one in this tab. */
export function pastedTextOfFile(file: File): string | undefined {
  return pastedTexts.get(file);
}

/** `copy` is `file` made again (its type cut to the media type), so it keeps the paste's words. */
export function keepPastedText(file: File, copy: File): File {
  const text = pastedTexts.get(file);
  if (text !== undefined) pastedTexts.set(copy, text);
  return copy;
}

/** Whether an attachment on the strip is named as a paste, so the next paste is numbered after it. */
function namedAsPaste(attachment: Attachment): boolean {
  return PASTED_TEXT_NAME.test(attachment.filename ?? "");
}

/** How many pastes are on the strip, so the next is numbered after them. */
export function pastesOn(attachments: readonly Attachment[]): number {
  return attachments.filter(namedAsPaste).length;
}

/** Where an attachment keeps a paste's words: on its metadata once uploaded, or as its held file. */
function wordsOf(attachment: Attachment): string | File | undefined {
  const metadata = attachment.metadata as
    | { pastedText?: unknown; heldFile?: unknown }
    | undefined;
  if (typeof metadata?.pastedText === "string") return metadata.pastedText;
  // The file a box with no conversation yet holds (`heldAttachmentsConfig`), kept over a reload.
  if (metadata?.heldFile instanceof File) return metadata.heldFile;
  return undefined;
}

/**
 * Whether an attachment on the strip is a paste whose words this box can put back. An uploaded
 * paste keeps them on its metadata, and a saved draft keeps them with it (`saved-draft.ts`).
 */
export function isPastedText(attachment: Attachment): boolean {
  return namedAsPaste(attachment) && wordsOf(attachment) !== undefined;
}

/** The words of a paste on the strip, to put back in the box. */
export async function readPastedText(
  attachment: Attachment,
): Promise<string | undefined> {
  const words = wordsOf(attachment);
  if (words === undefined || typeof words === "string") return words;
  return pastedTextOfFile(words) ?? (await words.text());
}
