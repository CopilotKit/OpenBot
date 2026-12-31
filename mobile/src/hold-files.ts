/**
 * FILES GO WHERE THE MESSAGE GOES.
 *
 * The server holds a file for the person's next message in one conversation (uploadConversationAttachment), and sends
 * what it holds there with that message (`attachmentsSentWithMessage`). A message can end up somewhere other than where
 * its files were held: Bots tagged in a main chat start a subthread and the message goes there, and a message written
 * on Home has no conversation until Send says which. So before a message is sent, its files are held in the
 * conversation it goes to: a file held there already stays, one held elsewhere is uploaded there again from the phone
 * and let go where it was, and one not held yet is uploaded there. Every send that can change where a message goes
 * sends its files through here.
 */
import { File } from "expo-file-system";
import { ORGANIZATION_ID } from "./api";
import {
  deleteAttachment,
  uploadConversationAttachment,
} from "./api/generated/conversations/conversations";

/** A file the person picked on the phone: its address there, the name its chip shows, and whether it is a picture. */
export type LocalFile = {
  key: string;
  uri: string;
  name: string;
  image: boolean;
};

/** A picked file, and where the server holds it for the next message, once it does. */
export type HeldFile = LocalFile & {
  held?: { conversationId: string; id: string };
};

/**
 * Hold `files` for the next message in `conversationId`, in their order, and answer them as held there. Each upload
 * that lands is reported through `onHeld` with every file as it stands, so a send that fails after it and is tried
 * again doesn't upload the same file twice. A file that can't be uploaded stops it: the server's words say why.
 */
export async function holdFilesIn(
  conversationId: string,
  files: readonly HeldFile[],
  onHeld?: (files: HeldFile[]) => void,
): Promise<HeldFile[]> {
  const now = [...files];
  for (const [index, file] of now.entries()) {
    if (file.held?.conversationId === conversationId) continue;
    // Expo's fetch sends a file it can read as a Blob: expo-file-system's File, at the picked file's address.
    const held = await uploadConversationAttachment(
      ORGANIZATION_ID,
      conversationId,
      { file: new File(file.uri) },
    );
    // Held in the conversation it was picked in, it would ride on the next message there: let it go.
    if (file.held)
      void deleteAttachment(ORGANIZATION_ID, file.held.id).catch(() => {});
    now[index] = { ...file, held: { conversationId, id: held.id } };
    onHeld?.([...now]);
  }
  return now;
}
