import type { Attachment } from "@copilotkit/react-core/v2";
import { attachmentUrl as storedAttachmentUrl } from "@openbot/shared/attachments";
import type { SentFile } from "@/lib/computers/sent-file";

/**
 * The files a person attached in a shared conversation's box, as a message carries them: each one
 * the box uploaded to the conversation (its `attachmentId`), named and sized as the box knew it. A
 * file still uploading has no id yet and is not among them; the box holds Send until it has one.
 */
export function sentFilesOf(attachments: readonly Attachment[]): SentFile[] {
  return attachments.flatMap((attachment) => {
    const metadata = attachment.metadata as
      | { attachmentId?: unknown; filename?: unknown }
      | undefined;
    const id = metadata?.attachmentId;
    if (typeof id !== "string") return [];
    const { source } = attachment;
    const name =
      typeof metadata?.filename === "string"
        ? metadata.filename
        : (attachment.filename ?? "File");
    return [
      {
        attachmentId: id,
        name,
        mimeType:
          source.type === "url" && source.mimeType
            ? source.mimeType
            : "application/octet-stream",
        sizeBytes:
          typeof attachment.size === "number" &&
          Number.isFinite(attachment.size)
            ? attachment.size
            : 0,
        url: storedAttachmentUrl(id),
      },
    ];
  });
}
