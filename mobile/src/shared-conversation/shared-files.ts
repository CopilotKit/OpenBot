/**
 * The files on a person's message, as rows the phone draws (MessageFiles): the files the server lists
 * on the message (`files` on listConversationMessages). Pure rules; it imports types only.
 */
import type { Attachment } from "../api/generated/model";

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
