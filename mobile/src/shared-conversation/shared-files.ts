/**
 * Files in a shared conversation, in the new design: a person attaches files to their message where the server takes
 * them (getDeployment's `sharedConversationAttachments`, S6), and everyone in it sees them on that message. Elsewhere
 * the box offers no attaching there, as the handoff says ("If shared send supports only text, hide unsupported
 * attachment actions there"). Pure rules, held by tests/shared-multiplayer.test.ts; it imports types only.
 */
import type { Attachment, Deployment } from "../api/generated/model";

/** Whether the box offers attaching in a shared conversation. Absent, as from an older server, is not. */
export function sharedAttachingOffered(
  deployment:
    | Pick<Deployment, "sharedConversationAttachments">
    | null
    | undefined,
): boolean {
  return deployment?.sharedConversationAttachments === true;
}

/** The ids to send with a message: the files up on the server, in the order attached. */
export function attachmentIdsOf(
  files: readonly { id?: string; uploading: boolean }[],
): string[] {
  return files.flatMap((file) => (file.id && !file.uploading ? [file.id] : []));
}

/** A file's size as the design's file row says it: "512 B", "4 KB", "1.2 MB". */
export function sizeSaid(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

/** The files a line carries, as rows: none where it carries none. */
export function filesOn(line: { files?: Attachment[] | null }): {
  id: string;
  name: string;
  size: string;
}[] {
  return (line.files ?? []).map((file) => ({
    id: file.id,
    name: file.name || "File",
    size: sizeSaid(file.sizeBytes),
  }));
}
