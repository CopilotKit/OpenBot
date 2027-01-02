import { useQuery } from "@tanstack/react-query";
import Papa from "papaparse";
import {
  createContext,
  lazy,
  type ReactElement,
  type ReactNode,
  Suspense,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  IconAlertTriangle,
  IconDownload,
  IconFileAttachment,
  IconMessage,
  IconX,
} from "@/components/icons";
import {
  AfterList,
  PlanRowButton,
  RowIcon,
  RowWords,
} from "@/components/planning/rows";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { attachmentAddress } from "@/lib/channels/attachments";
import {
  codeLanguageOf,
  fencedCode,
  type FilePreview,
  filePreviewOf,
  LARGEST_TEXT_SHOWN,
  MOST_PDF_PAGES,
  MOST_TABLE_COLUMNS,
  MOST_TABLE_ROWS,
} from "@/lib/channels/file-preview";
import {
  attachmentBytesQueryOptions,
  attachmentTextQueryOptions,
} from "@/lib/channels/queries";
import { fileSize, kindLabel } from "@/lib/computers/sent-file";
import { useRedesign } from "@/lib/deployment/queries";
import {
  attachInMessageBox,
  useMessageBoxTakesFiles,
} from "@/lib/hotkeys/type-to-focus";
import { unavailableSaid } from "@/lib/load-failure";
import { BotMarkdown, markdownComponents } from "@/lib/markdown";
import { cn } from "@/lib/utils";
import { VIEW_ONLY } from "@/lib/view-only";
import { unavailableSentence } from "./attachment-view";
import { FileTypeIcon } from "./file-icon";

// PDF.js is large; it is loaded the first time somebody opens a PDF, never with the conversation.
const PdfPages = lazy(() =>
  import("./pdf-pages").then((module) => ({ default: module.PdfPages })),
);

/** A file the conversation holds, as the viewer needs it. */
export type ViewedFile = {
  name: string;
  mimeType: string;
  sizeBytes?: number;
  /** The stored form every message uses, `/api/attachments/<id>`. */
  url: string;
};

/**
 * The largest PDF drawn in the viewer. Past it the file is a download: reading 100MB into a phone's
 * tab to draw it would be slower than the person's own PDF app.
 */
const LARGEST_PDF_SHOWN = 30 * 1024 * 1024;

/**
 * VIEW A FILE IN THE APP, WITH ITS DOWNLOAD BESIDE IT.
 *
 * Asked for in dogfooding (2026-12-14): on a phone, and on a computer, a file in a conversation
 * should be both viewable and downloadable. The leaders agree on the shape: the file is a card in the
 * conversation with two separate actions, and View opens it over the conversation with the file's
 * name, its Download and a Close along the top (Google Drive's and Slack's file viewers, ChatGPT's and
 * Gemini's file previews). On a phone it takes the whole screen, as theirs do; on a computer it is a
 * large dialog over the conversation, closed by Close, Escape or a click outside. What it draws is
 * chosen by the file's kind (`filePreviewOf`), and a kind no browser can draw (Word, Excel,
 * PowerPoint) says so with the Download, as Drive's "No preview available" does.
 *
 * Download is the same link every Download in the app is, so on an iPhone or iPad it still opens the
 * share sheet (`save-on-phone.ts`) and on a computer it is a download.
 *
 * Nothing is read until it is opened, and only this app's own files are offered (`url` is the stored
 * form); the trigger is the caller's, so each card puts View where its own buttons are.
 */
export function FileViewer({
  file,
  trigger,
  children,
  open: openAsked,
  onOpenChange,
}: {
  file: ViewedFile;
  /** The button that opens it, as the card draws its other buttons. */
  trigger?: ReactElement;
  /** What the button holds: its icon and label. */
  children?: ReactNode;
  /**
   * Opened by its caller rather than by a trigger of its own: a list (Files and links) that closes
   * as it opens a file keeps the viewer open after it.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [openOwn, setOpenOwn] = useState(false);
  const open = openAsked ?? openOwn;
  const setOpen = (next: boolean) => {
    setOpenOwn(next);
    onOpenChange?.(next);
  };
  const address = attachmentAddress(file.url);
  const kind = kindLabel(file.mimeType, file.name);
  return (
    <Dialog onOpenChange={setOpen} open={open}>
      {trigger ? (
        <DialogTrigger render={trigger} {...VIEW_ONLY}>
          {children}
        </DialogTrigger>
      ) : null}
      <DialogContent
        /*
         * The whole screen on a phone, under the notch and over the home bar (the safe areas), as a
         * file opened in any phone app is. A large dialog on a computer, tall enough for a page.
         */
        className="gap-0 overflow-hidden p-0 max-sm:inset-0 max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0 max-sm:pt-[env(safe-area-inset-top)] max-sm:pb-[env(safe-area-inset-bottom)] sm:h-[85svh] sm:max-w-4xl"
        data-file-viewer=""
        showCloseButton={false}
        {...VIEW_ONLY}
      >
        <header className="flex shrink-0 items-center gap-3 border-border border-b px-4 py-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-background text-muted-foreground">
            <FileTypeIcon className="size-4.5" mimeType={file.mimeType} />
          </span>
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-sm" title={file.name}>
              {file.name}
            </DialogTitle>
            <p className="truncate text-muted-foreground text-xs">
              {file.sizeBytes === undefined
                ? kind
                : `${kind} · ${fileSize(file.sizeBytes)}`}
            </p>
          </div>
          <Button
            aria-label={`Download ${file.name}`}
            nativeButton={false}
            render={<a download={file.name} href={address} />}
            size="sm"
            variant="outline"
          >
            <IconDownload data-icon="inline-start" />
            Download
          </Button>
          <DialogClose
            render={
              <Button aria-label="Close" size="icon-sm" variant="ghost" />
            }
          >
            <IconX />
          </DialogClose>
        </header>
        <div className="min-h-0 flex-1 overflow-auto bg-muted/40">
          {open ? <FileBody address={address} file={file} /> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** A file's page knows when its file can't be read, for "Attach again" (`FilePreviewPage`). */
const FileGoneContext = createContext<(() => void) | null>(null);

/**
 * A FILE'S PAGE IN THE NEW DESIGN'S SIDE PANEL (prototype `filePanel`), opened from Files and links
 * with Back to the list: its kind and size, the same preview the viewer draws, then the rows after
 * it: Download (or, for a file that can no longer be read, "Attach again", which opens the message
 * box's file picker where it takes files), and "Show in conversation".
 */
export function FilePreviewPage({
  file,
  showInConversation,
}: {
  file: ViewedFile;
  /** Takes the transcript to where the file was sent. Absent where that isn't known. */
  showInConversation?: () => void;
}) {
  const address = attachmentAddress(file.url);
  const kind = kindLabel(file.mimeType, file.name);
  const [gone, setGone] = useState(false);
  const takesFiles = useMessageBoxTakesFiles();
  return (
    <div className="flex min-h-full flex-col" data-slot="file-page">
      <p
        className="px-2.5 pt-1 pb-3 text-12 text-muted-foreground"
        data-slot="file-meta"
      >
        {file.sizeBytes === undefined
          ? kind
          : `${kind} · ${fileSize(file.sizeBytes)}`}
      </p>
      {/* On the panel itself, as the design's `fileTable` and `sampleFile` are: no box around it. */}
      <div className="min-h-0 overflow-auto">
        <FileGoneContext.Provider value={() => setGone(true)}>
          <FileBody address={address} file={file} />
        </FileGoneContext.Provider>
      </div>
      <AfterList>
        {gone ? (
          takesFiles ? (
            <PlanRowButton onClick={() => attachInMessageBox()}>
              <RowIcon icon={IconFileAttachment} />
              <RowWords title="Attach again" />
            </PlanRowButton>
          ) : null
        ) : (
          <a
            aria-label={`Download ${file.name}`}
            className="plan-row"
            download={file.name}
            href={address}
          >
            <RowIcon icon={IconDownload} />
            <RowWords title="Download" />
          </a>
        )}
        {showInConversation ? (
          <PlanRowButton onClick={showInConversation}>
            <RowIcon icon={IconMessage} />
            <RowWords title="Show in conversation" />
          </PlanRowButton>
        ) : null}
      </AfterList>
    </div>
  );
}

/** What the viewer draws for the file, by its kind. */
function FileBody({ file, address }: { file: ViewedFile; address: string }) {
  const preview = filePreviewOf(file.mimeType, file.name);
  const tooLarge =
    file.sizeBytes !== undefined &&
    ((preview === "pdf" && file.sizeBytes > LARGEST_PDF_SHOWN) ||
      (isText(preview) && file.sizeBytes > LARGEST_TEXT_SHOWN));
  if (preview === "none" || tooLarge)
    return <NoPreview file={file} reason={tooLarge ? "large" : "kind"} />;
  if (preview === "image") return <ImageBody address={address} file={file} />;
  if (preview === "pdf") return <PdfBody file={file} />;
  return <TextBody file={file} preview={preview} />;
}

function isText(preview: FilePreview): boolean {
  return preview === "code" || preview === "markdown" || preview === "table";
}

function ImageBody({ file, address }: { file: ViewedFile; address: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <Unavailable file={file} />;
  return (
    <div className="flex min-h-full items-center justify-center p-4">
      <img
        alt={file.name}
        className="max-h-full max-w-full rounded-md object-contain"
        onError={() => setFailed(true)}
        src={address}
      />
    </div>
  );
}

function PdfBody({ file }: { file: ViewedFile }) {
  const { data: bytes, error } = useQuery(
    attachmentBytesQueryOptions(file.url),
  );
  const [failed, setFailed] = useState(false);
  const [pages, setPages] = useState<number>();
  const held = unavailableSaid(error);
  if (held !== undefined) return <Held said={held} />;
  if (error) return <Unavailable file={file} />;
  if (failed) return <NoPreview file={file} reason="unreadable" />;
  if (!bytes) return <Loading />;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-3 sm:p-6">
      <Suspense fallback={<Loading />}>
        <PdfPages
          bytes={bytes}
          name={file.name}
          onFailed={() => setFailed(true)}
          onPages={setPages}
        />
      </Suspense>
      {pages !== undefined && pages > MOST_PDF_PAGES ? (
        <p className="py-2 text-center text-muted-foreground text-sm">
          Showing the first {MOST_PDF_PAGES} of {pages} pages. Download the file
          to read the rest.
        </p>
      ) : null}
    </div>
  );
}

function TextBody({
  file,
  preview,
}: {
  file: ViewedFile;
  preview: FilePreview;
}) {
  const { data: text, error } = useQuery(attachmentTextQueryOptions(file.url));
  const held = unavailableSaid(error);
  if (held !== undefined) return <Held said={held} />;
  if (error) return <Unavailable file={file} />;
  if (text === undefined) return <Loading />;
  if (text.length > LARGEST_TEXT_SHOWN)
    return <NoPreview file={file} reason="large" />;
  // An empty file says so, as the design's preview does, rather than drawing an empty block.
  if (text.trim() === "")
    return (
      <p
        className="p-6 text-center text-muted-foreground text-sm"
        data-no-preview="empty"
        role="note"
      >
        There’s no text in this file.
      </p>
    );
  if (preview === "table") return <CsvTable name={file.name} text={text} />;
  return (
    <div
      className={cn(
        "typeset typeset-reply mx-auto w-full max-w-3xl p-4 sm:p-6",
        /*
         * A FILE SHOWN AS CODE IS THE FILE, NOT A CODE BLOCK IN A REPLY. The viewer's own header
         * already names it, says its kind and has its Download, so the code block's header row (the
         * fence's language, empty for a .txt or a .log) and its Copy and Download are left out, as
         * GitHub's and Drive's file views draw the text straight under their own header. Found on
         * the real server (14 Dec): a .txt opened with an empty band above its first line.
         */
        preview === "code" &&
          "[&_[data-streamdown=code-block-header]]:hidden [&_div:has(>[data-streamdown=code-block-actions])]:hidden",
      )}
      data-file-text={preview}
    >
      <BotMarkdown components={markdownComponents}>
        {preview === "markdown"
          ? text
          : fencedCode(text, codeLanguageOf(file.name))}
      </BotMarkdown>
    </div>
  );
}

/** A CSV or TSV as a table, its first row as the headings, as Drive and Slack show one. */
function CsvTable({ text, name }: { text: string; name: string }) {
  const rows = useMemo(
    () =>
      Papa.parse<string[]>(text.replace(/^﻿/, ""), {
        skipEmptyLines: true,
        delimiter: name.toLowerCase().endsWith(".tsv") ? "\t" : "",
      }).data,
    [text, name],
  );
  const [head = [], ...body] = rows;
  const shown = body.slice(0, MOST_TABLE_ROWS);
  const widest = Math.max(head.length, ...shown.map((row) => row.length));
  // As many columns as the widest row, up to the cap: a very wide file would not draw in time.
  const columns = Math.min(widest, MOST_TABLE_COLUMNS);
  const cut = body.length > MOST_TABLE_ROWS || widest > MOST_TABLE_COLUMNS;
  const redesign = useRedesign();
  return (
    <div className="p-3 sm:p-6">
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        <Table aria-label={name}>
          <TableHeader>
            <TableRow>
              {Array.from({ length: columns }, (_, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a column is its place
                <TableHead key={index}>{head[index] ?? ""}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((row, rowIndex) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a row is its place in the file
              <TableRow key={rowIndex}>
                {Array.from({ length: columns }, (_, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a column is its place
                  <TableCell className="whitespace-nowrap" key={index}>
                    {row[index] ?? ""}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {cut ? (
        <p
          className="pt-3 text-center text-muted-foreground text-sm"
          data-slot="table-cut"
        >
          {/* The design's one note for both limits (`textPreview`); today's for rows alone. */}
          {redesign || widest > MOST_TABLE_COLUMNS
            ? `This preview shows up to ${MOST_TABLE_ROWS} rows and ${MOST_TABLE_COLUMNS} columns. Download the file to see it all.`
            : `Showing the first ${MOST_TABLE_ROWS} of ${body.length} rows. Download the file to see them all.`}
        </p>
      ) : null}
    </div>
  );
}

function Loading() {
  return (
    <div
      aria-live="polite"
      className="flex min-h-full items-center justify-center p-6 text-muted-foreground text-sm"
      role="status"
    >
      Loading…
    </div>
  );
}

/**
 * OpenBot holding off (busy, or a hold that says when to ask again): its own calm sentence, never the
 * red of a file that is gone. The file is asked for again by itself after the wait (query-client.ts).
 */
function Held({ said }: { said: string }) {
  return (
    <div
      aria-live="polite"
      className="flex min-h-full items-center justify-center p-6 text-center text-muted-foreground text-sm"
      role="status"
    >
      {said}
    </div>
  );
}

function Unavailable({ file }: { file: ViewedFile }) {
  // On a file's page, "Attach again" takes Download's place.
  const gone = useContext(FileGoneContext);
  useEffect(() => {
    gone?.();
  }, [gone]);
  return (
    <div
      className="flex min-h-full flex-col items-center justify-center gap-3 p-6 text-center text-destructive"
      role="note"
    >
      <IconAlertTriangle aria-hidden className="size-6" />
      <p className="text-sm">{unavailableSentence(file.name)}</p>
    </div>
  );
}

/**
 * A file the viewer can't draw: its kind, or its size, or a PDF that won't read. Says why, and points
 * to the Download along the top, which opens it in the person's own app (on an iPhone, through the
 * share sheet, where Quick Look opens Word, Excel and PowerPoint files).
 */
function NoPreview({
  file,
  reason,
}: {
  file: ViewedFile;
  reason: "kind" | "large" | "unreadable";
}) {
  const kind = kindLabel(file.mimeType, file.name);
  const description =
    reason === "large"
      ? "This file is too large to show here. Download it to open it."
      : reason === "unreadable"
        ? "This file couldn't be read here. Download it to open it."
        : "Download it to open it in another app.";
  return (
    <Empty className="min-h-full" data-no-preview={reason}>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileTypeIcon mimeType={file.mimeType} />
        </EmptyMedia>
        <EmptyTitle>
          {reason === "kind" ? `No preview for this ${kind}` : "No preview"}
        </EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
