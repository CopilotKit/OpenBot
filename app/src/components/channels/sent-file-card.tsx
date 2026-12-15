import { IconAlertTriangle, IconDownload, IconEye } from "@/components/icons";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { attachmentAddress } from "@/lib/channels/attachments";
import { attachmentTextQueryOptions } from "@/lib/channels/queries";
import { fileSize, kindLabel, type SentFile } from "@/lib/computers/sent-file";
import {
  isDiffFile,
  looksLikeUnifiedDiff,
  mayBeDiffText,
  type ParsedDiff,
  parseUnifiedDiff,
} from "@/lib/unified-diff";
import {
  AttachmentLightbox,
  unavailableSentence,
  useDocumentIsGone,
} from "./attachment-view";
import { CopyDiffButton, DiffBody, DiffCounts, DiffFrame } from "./diff-view";
import { FileTypeIcon } from "./file-icon";
import { FileViewer } from "./file-viewer";

/**
 * The largest text file read to be drawn as a diff in place. A diff a Bot sends to show a change is a
 * few kilobytes; one past this is a file to download, and is offered as one.
 */
export const LARGEST_DIFF_DRAWN_INLINE = 256 * 1024;

/**
 * The diff a sent file holds, once its text has been read, or null for a file that is not one: not
 * text that could be a diff, too large to draw, or text whose shape is not a diff's. A .diff or .patch
 * file is drawn from whatever it holds; a plain text file only when its text has a diff's shape (the
 * Bot that renamed its diff `.diff.txt`).
 */
export function useSentDiff(
  file: { name: string; mimeType: string; sizeBytes?: number; url: string },
  wanted: boolean,
): { text: string; diff: ParsedDiff } | null | undefined {
  const candidate =
    wanted &&
    mayBeDiffText(file.name, file.mimeType) &&
    (file.sizeBytes === undefined ||
      file.sizeBytes <= LARGEST_DIFF_DRAWN_INLINE);
  const options = attachmentTextQueryOptions(file.url);
  const { data: text, isError } = useQuery({
    ...options,
    enabled: candidate && options.enabled !== false,
  });
  if (!candidate || isError) return null;
  // Still being read.
  if (text === undefined) return undefined;
  if (!isDiffFile(file.name, file.mimeType) && !looksLikeUnifiedDiff(text))
    return null;
  const diff = parseUnifiedDiff(text);
  return diff.added + diff.removed > 0 ? { text, diff } : null;
}

/**
 * A diff a person attached, opened from its tile. The tile is one of a row of small tiles under the
 * person's message, too small for a diff, so it gets a button that opens the change in a dialog,
 * drawn as the Bot's diffs are (`DiffFrame`), with Copy beside the file's own Download. As claude.ai
 * and ChatGPT open a file's preview from its chip.
 */
export function AttachedDiffButton({
  file,
}: {
  file: { name: string; mimeType?: string; sizeBytes?: number; url: string };
}) {
  const [open, setOpen] = useState(false);
  const shown = useSentDiff({ ...file, mimeType: file.mimeType ?? "" }, open);
  const address = attachmentAddress(file.url);
  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger
        render={
          <Button
            aria-label={`Open ${file.name}`}
            size="icon-sm"
            variant="outline"
          />
        }
      >
        <IconEye />
      </DialogTrigger>
      <DialogContent className="sm:max-w-3xl">
        <DialogTitle className="truncate pr-8" title={file.name}>
          {file.name}
        </DialogTitle>
        <div className="-mx-2 min-h-0 overflow-y-auto px-2">
          {shown ? (
            <DiffFrame
              aside={
                <Button
                  aria-label={`Download ${file.name}`}
                  className="text-muted-foreground hover:text-foreground"
                  nativeButton={false}
                  render={<a download={file.name} href={address} />}
                  size="icon-xs"
                  variant="ghost"
                >
                  <IconDownload />
                </Button>
              }
              diff={shown.diff}
              limit={Number.POSITIVE_INFINITY}
              text={shown.text}
            />
          ) : shown === undefined ? (
            <p className="text-muted-foreground">Loading…</p>
          ) : (
            <p className="text-muted-foreground">
              This file has no changes to show. Download it to open it.
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A file a Bot sent from its computer, as it sits in the conversation.
 *
 * WHAT IT IS FOR. The Bot made something for the person (a chart, a report, a spreadsheet's CSV, a
 * PDF) and the person wants the thing itself, not a sentence saying where it is on a computer they
 * cannot open. So the card is the file: its name, its kind and size, a Download button, and for a
 * picture the picture itself, opening full size in the same lightbox the person's own pictures use.
 *
 * A DIFF IS THE CHANGE, SHOWN. A .diff or .patch file, or a text file whose text is one, is drawn as
 * the diff over its name (`DiffBody`, as a ```diff in a Bot's words is drawn), with Copy beside
 * Download, the width of the column like a code block. Found when a Bot showing a person its change
 * to a pull request sent it as a .diff.txt download, and the person saw a file name instead of the
 * change.
 *
 * Drawn from the tool call's answer alone, so a reopened conversation draws the same card, and read
 * from the conversation's own attachment address, so every member of the conversation can open it
 * and nobody else can. The server serves it with the type it found in the bytes, and only a picture
 * opens in the page from that address; View opens any file in the app's own viewer (`FileViewer`),
 * beside a Download that is still the share sheet on an iPhone.
 *
 * The person's own files draw as tiles in a row under their message. This is one file in the Bot's
 * answer, so it is one card the width of the column (up to a comfortable reading width), with the
 * same border, fill and corners as those tiles.
 *
 * COMPACT, for a list (an approval of a reply that carries the file): no margin and no picture
 * across the card, the picture shrunk into the icon's place, still opening full size.
 */
export function SentFileCard({
  file,
  compact = false,
}: {
  file: SentFile;
  compact?: boolean;
}) {
  const address = attachmentAddress(file.url);
  const picture = file.mimeType.toLowerCase().startsWith("image/");
  const [failedToLoad, setFailedToLoad] = useState(false);
  const gone = useDocumentIsGone(address, !picture);
  const shown = useSentDiff(file, !compact && !picture && !gone);

  if (failedToLoad || gone) {
    return (
      <div
        className={`${compact ? "" : "my-2 "}flex w-full max-w-sm items-center gap-3 rounded-xl border border-destructive border-dashed p-3 text-destructive`}
        role="note"
      >
        <IconAlertTriangle aria-hidden className="size-5 shrink-0" />
        <p className="min-w-0 text-sm">{unavailableSentence(file.name)}</p>
      </div>
    );
  }

  return (
    <figure
      aria-label={`File from the Bot: ${file.name}`}
      // What Files and links' Show in chat looks for (`lib/channels/show-in-chat.ts`).
      data-attachment-id={file.attachmentId}
      /*
       * A diff takes the column's width, as a code block does: its lines are code, and at a reading
       * width they would scroll sideways sooner than they need to.
       */
      className={`${compact ? "" : "my-2 "}flex w-full ${shown ? "" : "max-w-sm "}flex-col overflow-hidden rounded-xl border border-border bg-muted/40`}
    >
      {picture && !compact ? (
        <AttachmentLightbox filename={file.name} url={address}>
          <img
            alt={file.name}
            className="max-h-64 w-full bg-muted object-contain"
            decoding="async"
            onError={() => setFailedToLoad(true)}
            src={address}
          />
        </AttachmentLightbox>
      ) : null}
      {shown ? (
        <div className="min-w-0 border-border border-b bg-background">
          <DiffBody diff={shown.diff} />
        </div>
      ) : null}
      <figcaption
        className={`flex items-center gap-3 p-3 ${picture && !compact ? "border-border border-t" : ""}`}
      >
        {picture && compact ? (
          <AttachmentLightbox filename={file.name} url={address}>
            <img
              alt={file.name}
              className="size-10 shrink-0 rounded-lg border border-border bg-muted object-cover"
              decoding="async"
              onError={() => setFailedToLoad(true)}
              src={address}
            />
          </AttachmentLightbox>
        ) : (
          <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-background text-muted-foreground">
            <FileTypeIcon
              className="size-5"
              mimeType={shown ? "text/x-diff" : file.mimeType}
            />
          </span>
        )}
        <span className="min-w-0 flex-1">
          {/* `title` because a long name is cut, not wrapped, in the narrow column. */}
          <span
            className="block truncate font-medium text-sm"
            title={file.name}
          >
            {file.name}
          </span>
          <span className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground text-xs">
            <span>
              {shown ? "Diff" : kindLabel(file.mimeType, file.name)} ·{" "}
              {fileSize(file.sizeBytes)}
            </span>
            {shown ? (
              <DiffCounts
                added={shown.diff.added}
                removed={shown.diff.removed}
              />
            ) : null}
          </span>
        </span>
        {shown ? (
          <CopyDiffButton outlined text={shown.text} />
        ) : (
          /*
           * View opens the file over the conversation, with its Download (`FileViewer`). Its icon
           * alone, as the eye on a person's own file tile is, so the card keeps its width (a Bot's
           * picture card is drawn as wide as this one) and the file's name keeps its room. A diff
           * drawn in place is already in view.
           */
          <FileViewer
            file={file}
            trigger={
              <Button
                aria-label={`View ${file.name}`}
                size="icon-sm"
                variant="outline"
              />
            }
          >
            <IconEye />
          </FileViewer>
        )}
        <Button
          aria-label={`Download ${file.name}`}
          nativeButton={false}
          render={<a download={file.name} href={address} />}
          size="sm"
          variant="outline"
        >
          <IconDownload data-icon="inline-start" />
          {/* In a list on a phone the button is its icon, so the file's name and size keep the room. */}
          <span className={compact ? "max-sm:sr-only" : undefined}>
            Download
          </span>
        </Button>
      </figcaption>
    </figure>
  );
}
