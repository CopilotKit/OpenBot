/**
 * A Bot sending a file from its computer to the person, into the conversation.
 *
 * The server pulls the file through the computer's governed download (the policy decides, an
 * approval rule may ask, the audit trail records it), checks it as it checks an upload, and stores it
 * as an attachment of the conversation. The answer carries the stored file, and the conversation
 * draws it as a card any member can open (app/src/lib/computers/sent-file.ts).
 *
 * The name and the description are the server's too, for the turns it runs itself: change them
 * together.
 */
import { acceptedFilesInWords } from "./attachments";

export const SEND_FILE_TOOL = "computer_send_file";

/**
 * What a Bot may send is what a person may attach: the one list in attachments.ts
 * (`ACCEPTED_FILE_TYPES`). The description and the refusal both say it from there.
 */
export const SEND_FILE_TOOL_DESCRIPTION = `Send a file from your workspace to the person, into this conversation, where they and everyone in it can open and download it. Use this whenever you made a file for them (a chart, a report, a spreadsheet, a slide deck, a CSV, a PDF) instead of only saying where it is: they cannot reach your computer's files any other way. Give the path relative to your workspace, such as reports/august.pdf. You can send ${acceptedFilesInWords()}; anything else is refused. You are told whether it arrived. It shows in the conversation as a card with its own Download button; to link it in your words, link the url the answer gives, never its path on your computer, which nobody else can open. A file that isn't in your workspace goes with send_file instead, with its contents.`;

/**
 * A Bot sending a file it has the contents of, wherever it made it: its own machine, a connected
 * Bot's sandbox, or text it wrote out. Every Bot holds it on every run, whether or not it has an
 * OpenBot computer, and the server answers it: it stores the bytes exactly as it stores a file from
 * the computer (the same types, limits and checks), and answers in the same shape, so the
 * conversation draws the same card (app/src/lib/copilot/send-file-tool.tsx).
 *
 * WHY A SECOND TOOL, NOT A SECOND WAY TO CALL THE FIRST. `computer_send_file` names a path, and the
 * server pulls that path through the computer's governed download; it is offered only with the
 * computer. A Bot that works on its own machine has no such computer, and no path OpenBot can reach.
 * Folded into one tool, its path would mean nothing for most of the Bots that hold it, and its
 * offer could follow neither the computer nor every Bot. So the computer keeps its tool, and this one
 * carries the bytes.
 *
 * Found by a customer's connected Bot, which said it had "no file-attachment channel" and told the
 * person to pick the file up from a path on its machine.
 */
export const SEND_FILE_CONTENTS_TOOL = "send_file";

/** How the contents are written: the text itself, or base64 for anything that isn't text. */
export const SEND_FILE_ENCODINGS = ["text", "base64"] as const;
export type SendFileEncoding = (typeof SEND_FILE_ENCODINGS)[number];

export const SEND_FILE_CONTENTS_TOOL_DESCRIPTION = `Send a file you made to the person, into this conversation, where they and everyone in it can open and download it. Give its name with its extension, such as report.md or chart.png, and its whole contents: the text itself for a text file (Markdown, plain text, CSV, JSON, HTML), or the bytes in base64 with encoding "base64" for anything else (a PDF, a picture, a spreadsheet, a slide deck). Use this whenever you made a file for them anywhere OpenBot can't reach, such as on your own machine, or wrote one out yourself: the person can't open any path on your machine, so never tell them to pick a file up from one. For a file in your OpenBot computer's workspace, use ${SEND_FILE_TOOL} with its path instead. You can send ${acceptedFilesInWords()}; anything else is refused, and so is a file over the size limit. You are told whether it arrived. It shows in the conversation as a card with its own Download button; to link it in your words, link the url the answer gives.`;

/** What the person reads when a Bot tried to send a kind of file it can't. */
export function sendFileUnsupported(name: string): string {
  return `${name} can't be sent. Bots can send ${acceptedFilesInWords()}.`;
}

/** The tools whose answer is a file the Bot sent, in the one shape the card reads. */
export function isSendFileTool(name: string): boolean {
  return name === SEND_FILE_TOOL || name === SEND_FILE_CONTENTS_TOOL;
}

/** What a surface with no conversation to send into answers. */
export const SEND_FILE_NO_CONVERSATION =
  "Files can only be sent in a conversation. Nothing was sent.";
