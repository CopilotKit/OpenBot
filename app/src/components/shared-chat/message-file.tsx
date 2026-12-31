import { FileViewer } from "@/components/channels/file-viewer";
import {
  IconDownload,
  IconFile,
  IconFileSpreadsheet,
} from "@/components/icons";
import { attachmentAddress } from "@/lib/channels/attachments";
import { fileSize, type SentFile } from "@/lib/computers/sent-file";
import { cn } from "@/lib/utils";

/**
 * A file a person sent with their message in a shared conversation, under its words (the design's
 * `.messageFile`): one row up to 315px, on the page's face with 3px corners. Pressed, the row opens
 * the file in the app's viewer ("View {name}"); the arrow beside it downloads it. Each is at least
 * 44px on a phone.
 *
 * Read from the conversation's own address, so only the people in it can open it, and nobody once
 * they are taken out.
 */
export function MessageFile({
  file,
  className,
}: {
  file: SentFile;
  className?: string;
}) {
  const address = attachmentAddress(file.url);
  const Icon = /\.(csv|tsv)$/i.test(file.name) ? IconFileSpreadsheet : IconFile;
  return (
    <div
      className={cn(
        "my-[5px] flex w-[min(100%,315px)] min-w-0 items-center gap-[2px] rounded-md bg-background p-1 text-left whitespace-normal",
        className,
      )}
      // What Files and links' Show in chat looks for (`lib/channels/show-in-chat.ts`).
      data-attachment-id={file.attachmentId}
      data-slot="message-file"
    >
      <FileViewer
        file={file}
        trigger={
          <button
            aria-label={`View ${file.name}`}
            className="flex min-w-0 flex-1 items-center justify-start gap-[9px] rounded-md px-[7px] py-[5px] text-left text-[13px]/[1.4] hover:bg-accent phone:min-h-11"
            type="button"
          />
        }
      >
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 wrap-anywhere">
          <b className="block font-[540]">{file.name}</b>
          <small className="block text-[12px] font-[430] text-muted-foreground">
            {fileSize(file.sizeBytes)}
          </small>
        </span>
      </FileViewer>
      <a
        aria-label={`Download ${file.name}`}
        className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground phone:size-11"
        download={file.name}
        href={address}
        title={`Download ${file.name}`}
      >
        <IconDownload aria-hidden className="size-4" />
      </a>
    </div>
  );
}
