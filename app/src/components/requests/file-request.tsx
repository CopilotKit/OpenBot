import { useMutation, useQuery } from "@tanstack/react-query";
import { type DragEvent, useId, useRef, useState } from "react";
import { GalleryMarkdown } from "@/components/gallery/markdown";
import {
  IconFileAttachment,
  IconFileText,
  IconLock,
  IconX,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { attachableFilesSentence } from "@/lib/channels/attachments";
import { answerLine } from "@/lib/channels/unsent";
import { stopIfReadOnly } from "@/lib/licence/read-only";
import { failureSaid } from "@/lib/load-failure";
import { useWorkDock } from "@/lib/requests/drawn-once";
import {
  answerRequestMutationOptions,
  giveFileMutationOptions,
} from "@/lib/requests/mutations";
import {
  type BotRequest,
  openRequestsQueryOptions,
  recentlyClosedRequestsQueryOptions,
} from "@/lib/requests/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/*
 * A BOT'S REQUEST FOR A FILE, AND THE PRIVATE PICKER IT OPENS.
 *
 * A Bot that needs a file only the person has asks with `ask_person` and `file: true`; the server keeps
 * it as a question that wants a file (`question.wants: "file"`), one request with one id wherever it
 * shows: the call's card in the chat, the decision dock, Inbox. Each offers Add a source, which opens
 * the same picker: one file dropped or chosen, a note if the person likes, then Send file. The file
 * goes up to the request's conversation as any attachment does and answers the request by its id
 * (`giveFileMutationOptions`); the Bot gets it with the answer, never in its tool call's arguments.
 * I don't have it answers once, in words, so the Bot is told and carries on.
 *
 * As Claude Code asks with one tool and MCP's elicitation reports accept, decline or cancel once; as
 * MCP's files draft keeps the bytes out of the model's context (blog.modelcontextprotocol.io, 10 Nov
 * 2026). Closing the picker is neither: the request still waits, in the dock and in Inbox.
 */

/** The words of the one action that opens the picker, the design's own (`sourceNeeded`). */
export const ADD_A_SOURCE = "Add a source";

/** What the person says, in words, when they have no such file. */
const NO_FILE = "I don't have that file.";

/** Whether a request is a Bot's question that wants a file. */
export function wantsFile(request: BotRequest | undefined): boolean {
  return request?.kind === "question" && request.question?.wants === "file";
}

/** A size as a person reads it. */
function sizeSaid(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Add a source: the Bot's colour where its request is answered (the dock's Allow once, a chat card's
 * one action), and the picker it opens.
 */
export function AddSourceButton({
  request,
  className,
  size = "default",
  disabled,
}: {
  request: BotRequest;
  className?: string;
  size?: "default" | "sm";
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        className={className}
        data-add-source=""
        disabled={disabled || !request.canAnswer}
        onClick={() => setOpen(true)}
        size={size}
        variant="bot"
      >
        <IconFileAttachment aria-hidden data-icon="inline-start" />
        {ADD_A_SOURCE}
      </Button>
      <FileRequestDialog onOpenChange={setOpen} open={open} request={request} />
    </>
  );
}

/**
 * The private picker: one file, dropped or chosen, and a note. Nothing leaves the person's computer
 * until Send file, and then only to this request's conversation.
 */
export function FileRequestDialog({
  request,
  open,
  onOpenChange,
}: {
  request: BotRequest;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [over, setOver] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const noteId = useId();
  const give = useMutation(giveFileMutationOptions(queryClient));
  const decline = useMutation(answerRequestMutationOptions(queryClient));
  const busy = give.isPending || decline.isPending;
  const error = give.error ?? decline.error;
  const noPlace = !request.conversationId;

  const pick = (chosen: File | undefined) => {
    if (!chosen) return;
    setRefusal(
      chosen.size === 0
        ? `'${chosen.name}' is empty. Choose a file with something in it.`
        : null,
    );
    setFile(chosen.size === 0 ? null : chosen);
    give.reset();
  };
  const close = (next: boolean) => {
    if (busy) return;
    if (!next) {
      setFile(null);
      setNote("");
      setRefusal(null);
      give.reset();
      decline.reset();
    }
    onOpenChange(next);
  };
  const send = () => {
    if (!file || busy || stopIfReadOnly()) return;
    give.mutate(
      { request, file, note },
      { onSuccess: () => onOpenChange(false) },
    );
  };
  const none = () => {
    if (busy || stopIfReadOnly()) return;
    decline.mutate(
      { request, answer: { response: NO_FILE } },
      { onSuccess: () => onOpenChange(false) },
    );
  };
  const dropped = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setOver(false);
    if (busy) return;
    pick(event.dataTransfer.files[0]);
  };

  return (
    <Dialog onOpenChange={close} open={open}>
      <DialogContent className="file-request-dialog">
        <DialogHeader>
          <DialogTitle>{ADD_A_SOURCE}</DialogTitle>
          {/* What the Bot asked for, whole, drawn as the chat draws it. */}
          <DialogDescription render={<div />}>
            <GalleryMarkdown className="card-words">
              {request.subject}
            </GalleryMarkdown>
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="file-request-body">
          {file ? (
            <div className="file-request-chosen" data-slot="chosen-file">
              <span aria-hidden className="file-request-tile">
                <IconFileText />
              </span>
              <span className="file-request-name">
                <bdi>{file.name}</bdi>
                <span>{sizeSaid(file.size)}</span>
              </span>
              <Button
                aria-label={`Remove ${file.name}`}
                disabled={busy}
                onClick={() => setFile(null)}
                size="icon-sm"
                variant="ghost"
              >
                <IconX aria-hidden />
              </Button>
            </div>
          ) : (
            <section
              aria-label="Drop a file here"
              className={cn("file-request-drop", over && "is-over")}
              onDragLeave={() => setOver(false)}
              onDragOver={(event) => {
                event.preventDefault();
                setOver(true);
              }}
              onDrop={dropped}
            >
              <span aria-hidden className="file-request-tile">
                <IconFileAttachment />
              </span>
              <p className="file-request-lead">Drop a file here, or</p>
              <Button
                disabled={busy || noPlace}
                onClick={() => input.current?.click()}
                size="sm"
                variant="outline"
              >
                Choose a file
              </Button>
              <p className="file-request-hint">{attachableFilesSentence()}</p>
              <input
                aria-hidden
                className="sr-only"
                onChange={(event) => {
                  pick(event.target.files?.[0]);
                  event.target.value = "";
                }}
                ref={input}
                tabIndex={-1}
                type="file"
              />
            </section>
          )}
          <div className="file-request-note">
            <label htmlFor={noteId}>Note (optional)</label>
            <Textarea
              disabled={busy}
              id={noteId}
              maxLength={6000}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Say which part matters"
              rows={2}
              value={note}
            />
          </div>
          <p className="file-request-private">
            <IconLock aria-hidden />
            Goes to your Bot with your answer, in this conversation only.
          </p>
          {noPlace ? (
            <p className="file-request-error" role="alert">
              This request isn't in a conversation, so it can't take a file.
              Write a reply instead.
            </p>
          ) : refusal ? (
            <p className="file-request-error" role="alert">
              {refusal}
            </p>
          ) : error ? (
            <p className="file-request-error" role="alert">
              {failureSaid(answerLine(error))}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="file-request-footer">
          <Button disabled={busy} onClick={none} variant="ghost">
            {decline.isPending ? "Sending…" : "I don't have it"}
          </Button>
          <Button
            aria-busy={give.isPending || undefined}
            disabled={!file || busy || noPlace}
            onClick={send}
            variant="bot"
          >
            {give.isPending ? "Sending…" : "Send file"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The file a closed request was given, as its receipt names it. */
function givenFileOf(request: BotRequest | undefined) {
  return request?.receipt?.answer?.file ?? undefined;
}

/**
 * The request a call asked, of the person's: by the call's id where the server kept it, else the file
 * question in words the same as the call's (a Bot connected over AG-UI whose call reached the server
 * without its id). Open ones first, from the dock where it is in charge; then those closed lately.
 */
function useRequestOfCall(toolCallId: string | undefined, question: string) {
  const dock = useWorkDock();
  const openList = useQuery({
    ...openRequestsQueryOptions(null, null),
    enabled: dock === null,
  });
  const open = dock?.requests ?? openList.data?.requests ?? [];
  const matches = (request: BotRequest) =>
    wantsFile(request) &&
    (toolCallId && request.toolCallId
      ? request.toolCallId === toolCallId
      : request.subject === question);
  const waiting = open.find(matches);
  const closed = useQuery({
    ...recentlyClosedRequestsQueryOptions(),
    enabled: !waiting && (dock !== null || openList.isFetched),
  });
  return {
    request: waiting ?? closed.data?.find(matches),
    settled: Boolean(waiting) || closed.isFetched,
  };
}

/**
 * THE CARD A BOT'S CALL FOR A FILE DRAWS IN THE CHAT, in each of its states: waiting (Needs a
 * source, with Add a source), given (the file's name and type), answered without one, or ended. Drawn
 * from the request on the server, found by the call, so it reads the same after a reload as live.
 */
export function FileRequestCard({
  question,
  toolCallId,
  running,
}: {
  question: string;
  toolCallId: string | undefined;
  /** The call itself is still on its way. */
  running: boolean;
}) {
  const { request, settled } = useRequestOfCall(toolCallId, question);
  // Where the dock is in charge it draws the question, once (`drawn-once.ts`): the card leads there.
  const dock = useWorkDock();
  const given = givenFileOf(request);
  const state = !request
    ? running || !settled
      ? "asking"
      : "unknown"
    : request.state === "open"
      ? "waiting"
      : given
        ? "given"
        : request.state === "answered"
          ? "declined"
          : "ended";
  const label = {
    asking: "Asking you for a file",
    waiting: "Needs a source",
    given: "Source added",
    declined: "Answered without a file",
    ended: "Request ended",
    unknown: "Asked you for a file",
  }[state];
  return (
    <article
      aria-label={label}
      className="file-request-card"
      data-request-id={request?.id}
      data-state={state}
    >
      <header className="file-request-card-head">
        <span aria-hidden className="file-request-tile">
          <IconFileAttachment />
        </span>
        <span className="file-request-card-label">{label}</span>
      </header>
      <GalleryMarkdown className="card-words file-request-card-question">
        {question}
      </GalleryMarkdown>
      {state === "given" && given ? (
        <div className="file-request-chosen" data-slot="given-file">
          <span aria-hidden className="file-request-tile">
            <IconFileText />
          </span>
          <span className="file-request-name">
            <bdi>{given.name}</bdi>
            <span>{given.mimeType}</span>
          </span>
        </div>
      ) : null}
      {state === "waiting" && request ? (
        <div className="file-request-card-actions">
          {dock ? (
            <Button
              onClick={() => dock.review(request.id)}
              size="sm"
              variant="outline"
            >
              Review request
            </Button>
          ) : (
            <AddSourceButton request={request} size="sm" />
          )}
        </div>
      ) : null}
    </article>
  );
}
