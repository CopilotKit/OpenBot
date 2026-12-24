/**
 * A file a conversation brought from elsewhere (ChatGPT, Claude, Grok) named but did not carry.
 *
 * An export keeps a file's name and not always the file: Claude's keeps no file bytes at all
 * (support.claude.com/en/articles/9450526), ChatGPT's leaves out a picture it no longer has, and
 * Grok's can name an asset it never wrote. ChatGPT and Claude keep such a file's card in the
 * conversation and tell the model it is gone when it is asked about; Gemini's import brings the
 * words alone. OpenBot keeps the card: the person sees a file chip with the file's name and "Not in
 * the Claude export", and the Bot reads one plain line saying the same, in the words the server
 * already uses for a file it can't show (`[attachment "x" is no longer available]`,
 * channels/attachment-parts.ts).
 *
 * THE LINE IS THE CARRIER, ON PURPOSE. A conversation's history is kept by the backend as AG-UI
 * messages, and a file with no bytes has no address to point a part at. Plain text is the one
 * shape every Bot reads as it is, a Bot connected over plain AG-UI included, so the line goes in
 * the message as text and the front end draws the chip from it. Written by the import
 * (imports/apply-conversations.ts in the backend), read by the transcript (chat-messages.ts).
 */

/** The line standing for one file the export didn't carry. On a line of its own. */
export function notInExportLine(name: string, product: string): string {
  return `[attachment "${oneLine(name)}" was not included in the ${oneLine(product)} export]`;
}

export type NotInExport = { name: string; product: string };

const LINE = /^\[attachment "(.+)" was not included in the (.+?) export\]$/;

/** The file one line stands for, or null when it is any other line. */
export function readNotInExportLine(line: string): NotInExport | null {
  const found = LINE.exec(line.trim());
  return found?.[1] && found[2] ? { name: found[1], product: found[2] } : null;
}

/**
 * A text's lines that stand for a file the export didn't carry, and the text without them.
 * The text comes back as it was when it holds none.
 */
export function readNotInExportLines(text: string): {
  text: string;
  files: NotInExport[];
} {
  if (!text.includes(" export]")) return { text, files: [] };
  const files: NotInExport[] = [];
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    const file = readNotInExportLine(line);
    if (file) files.push(file);
    else kept.push(line);
  }
  if (files.length === 0) return { text, files };
  return { text: kept.join("\n").trim(), files };
}

/*
 * WHICH MESSAGES CAME WITH THE IMPORT. The line above is drawn as a card only on a message the
 * import brought: one a person types later in OpenBot is their own words and is drawn as they
 * typed them, the same line included. A message the import brought carries it in its id, which
 * the backend gives every message it imports (its id in the export, after this prefix and the
 * source) and which the history keeps as the message's id.
 */
const IMPORTED = "imported:";

/** The id a message the import brought has in its conversation. */
export function importedMessageId(source: string, externalId: string): string {
  return `${IMPORTED}${source}:${externalId}`;
}

/** Whether a message came with an import, rather than being said in OpenBot. */
export function isImportedMessageId(id: string): boolean {
  return id.startsWith(IMPORTED);
}

/** A name on one line: a line break in it would split the line in two. */
function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}
