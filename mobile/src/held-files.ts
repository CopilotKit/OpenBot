import type { Deployment } from "./api/generated/model";

/**
 * The files a person picks for their next message are uploaded at once, and the server holds them
 * until that message is sent (uploadConversationAttachment). These are the two rules the message box
 * keeps about them, kept apart from the screen so they can be checked without a phone.
 */

/**
 * Whether the message box offers attaching at all: only where this OpenBot says the files held for
 * a message go with it when it is sent (`attachmentsSentWithMessage` in getDeployment). An older
 * OpenBot sends the text alone and leaves the files where they are, so the Bot was told nothing had
 * been attached while the person saw their photo go. Absent, as from such a server, is not offered.
 */
export function attachingOffered(
  deployment: Pick<Deployment, "attachmentsSentWithMessage"> | null | undefined,
): boolean {
  return deployment?.attachmentsSentWithMessage === true;
}

/** What the person is told when they send while a file is still on its way to the server. */
export const STILL_UPLOADING =
  "Wait for your files to finish uploading, then send.";

/**
 * Why a message can't go yet, or null when it can. A file still uploading isn't held by the server,
 * so a message sent now would go without it, and the file would ride on the next message instead.
 * Send waits until every file is up, as Claude's and ChatGPT's apps hold Send during an upload.
 */
export function sendWaitsOn(
  files: readonly { uploading: boolean }[],
): string | null {
  return files.some((file) => file.uploading) ? STILL_UPLOADING : null;
}
