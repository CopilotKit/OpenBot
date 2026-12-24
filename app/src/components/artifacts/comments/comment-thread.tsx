import { formatDateTime } from "@openbot/shared/time-text";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconDots,
  IconMessageCircle,
  IconSparkles,
  IconTrash,
} from "@/components/icons";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  forgetCommentDraft,
  replyDraft,
  useCommentDraft,
} from "@/lib/artifacts/comments/draft";
import {
  deleteCommentMutationOptions,
  replyToCommentThreadMutationOptions,
  sendCommentThreadToBotMutationOptions,
  setCommentThreadResolvedMutationOptions,
} from "@/lib/artifacts/comments/mutations";
import {
  authorName,
  type Comment,
  type CommentAnchor,
  type CommentThread,
} from "@/lib/artifacts/comments/queries";
import { failureSaid } from "@/lib/load-failure";
import { relativeTime, relativeTimeShort } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { CommentComposer } from "./comment-composer";
import { AnchorQuote, CommentAuthorAvatar } from "./comment-parts";
import { SendToBotButton } from "./send-to-bot";

/**
 * One comment thread on an artifact, as a card in the comments panel: where it points, its comments
 * oldest first, who it was sent to and how that stands, and what the person may do with it. Every
 * "may" is the server's: Resolve and Reopen only where it says `canResolve`, Delete only where a
 * comment says `canDelete`.
 */
export function CommentThreadCard({
  thread,
  currentVersion,
  artifactBotId,
  madeByBot = false,
  onSelectAnchor,
}: {
  thread: CommentThread;
  currentVersion: number;
  artifactBotId: string | null;
  madeByBot?: boolean;
  onSelectAnchor?: (anchor: CommentAnchor) => void;
}) {
  // A reply begun and not sent is kept with its thread: wherever the thread is drawn, and when it is
  // drawn again, the box is open with it.
  const draft = replyDraft(thread.artifactId, thread.id);
  const [written] = useCommentDraft(draft);
  const [opened, setReplying] = useState(false);
  const replying = opened || written.trim() !== "";
  const reply = useMutation(replyToCommentThreadMutationOptions(queryClient));
  const resolve = useMutation(
    setCommentThreadResolvedMutationOptions(queryClient),
  );
  const send = useMutation(sendCommentThreadToBotMutationOptions(queryClient));
  const remove = useMutation(deleteCommentMutationOptions(queryClient));
  /** The comment asked about before it is deleted, kept while the dialog closes. */
  const [deleting, setDeleting] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const resolved = thread.status === "resolved";
  const failure =
    reply.error ??
    resolve.error ??
    send.error ??
    // A refused delete is said in the dialog that asked, while it is open.
    (asking ? null : remove.error);
  const busy = resolve.isPending || send.isPending;
  const waiting = thread.botRequest?.state === "waiting";

  return (
    <Card
      aria-label={`Comment thread by ${authorName(thread.createdBy)}`}
      className={cn("flex flex-col gap-3 p-3", resolved && "bg-muted/40")}
      data-thread={thread.id}
      role="article"
    >
      <AnchorQuote
        anchor={thread.anchor}
        currentVersion={currentVersion}
        onSelect={onSelectAnchor}
        version={thread.version}
      />
      <ol className="flex flex-col gap-3">
        {thread.comments.map((comment) => (
          <CommentRow
            comment={comment}
            deleting={remove.isPending}
            key={comment.id}
            onDelete={() => {
              remove.reset();
              setDeleting(comment.id);
              setAsking(true);
            }}
          />
        ))}
      </ol>
      <ConfirmDialog
        action="Delete"
        error={remove.error}
        onConfirm={() => {
          if (!deleting) return;
          remove.mutate(
            {
              artifactId: thread.artifactId,
              threadId: thread.id,
              commentId: deleting,
            },
            { onSuccess: () => setAsking(false) },
          );
        }}
        onOpenChange={setAsking}
        open={asking}
        pending={remove.isPending}
        pendingAction="Deleting…"
        title="Delete this comment?"
      >
        <p>
          It's gone for everyone who can see this artifact. You can't undo this.
        </p>
      </ConfirmDialog>
      <BotRequestLine thread={thread} />
      {resolved && thread.resolvedBy ? (
        <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
          <IconCircleCheck aria-hidden className="size-3.5 text-success" />
          Resolved by {authorName(thread.resolvedBy)}
          {thread.resolvedAt ? ` ${relativeTime(thread.resolvedAt)}` : ""}
        </p>
      ) : null}
      {failure ? (
        <p className="text-destructive text-xs" role="alert">
          {failureSaid(failure)}
        </p>
      ) : null}
      {replying ? (
        <CommentComposer
          autoFocus
          draft={draft}
          label="Reply"
          onCancel={() => {
            forgetCommentDraft(draft);
            setReplying(false);
          }}
          onSubmit={async (body) => {
            try {
              await reply.mutateAsync({
                artifactId: thread.artifactId,
                threadId: thread.id,
                body,
              });
              setReplying(false);
              return true;
            } catch {
              return false;
            }
          }}
          pending={reply.isPending}
          placeholder={resolved ? "Reply to reopen it" : "Reply"}
          submitLabel="Reply"
        />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => setReplying(true)} size="sm" variant="ghost">
            <IconMessageCircle data-icon="inline-start" />
            Reply
          </Button>
          {thread.canResolve ? (
            <Button
              disabled={busy}
              onClick={() =>
                resolve.mutate({
                  artifactId: thread.artifactId,
                  threadId: thread.id,
                  resolved: !resolved,
                })
              }
              size="sm"
              variant="ghost"
            >
              {resolved ? null : <IconCircleCheck data-icon="inline-start" />}
              {resolved ? "Reopen" : "Resolve"}
            </Button>
          ) : null}
          {resolved ? null : (
            <div className="ml-auto">
              <SendToBotButton
                defaultBotId={thread.botRequest?.botId ?? artifactBotId}
                madeByBot={madeByBot}
                disabled={busy || waiting}
                onSend={(botId) =>
                  send.mutate({
                    artifactId: thread.artifactId,
                    threadId: thread.id,
                    ...(botId ? { botId } : {}),
                  })
                }
              />
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function CommentRow({
  comment,
  onDelete,
  deleting,
}: {
  comment: Comment;
  onDelete: () => void;
  deleting: boolean;
}) {
  const name = authorName(comment.author);
  return (
    <li className="flex gap-2" data-comment={comment.id}>
      <span className="pt-0.5">
        <CommentAuthorAvatar author={comment.author} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="truncate font-medium text-sm" title={name}>
            {name}
          </span>
          <time
            className="shrink-0 text-muted-foreground text-xs"
            dateTime={comment.createdAt}
            title={formatDateTime(comment.createdAt)}
          >
            {relativeTimeShort(comment.createdAt)}
          </time>
          {comment.canDelete ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label="More for this comment"
                className="ml-auto"
                render={<Button size="icon-xs" variant="ghost" />}
              >
                <IconDots />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-40">
                <DropdownMenuItem
                  disabled={deleting}
                  onClick={onDelete}
                  variant="destructive"
                >
                  <IconTrash />
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
        <p className="whitespace-pre-wrap break-words text-sm">
          {comment.body}
        </p>
      </div>
    </li>
  );
}

/** Who the thread was sent to, and how that stands: working on it, answered, or couldn't. */
function BotRequestLine({ thread }: { thread: CommentThread }) {
  const request = thread.botRequest;
  if (!request) return null;
  const bot = request.botName?.trim() || "The Bot";
  const conversation = request.conversationId ? (
    <Link
      className="font-medium text-foreground underline-offset-4 hover:underline"
      params={{ channelId: request.conversationId }}
      to="/channel/$channelId"
    >
      Open the conversation
    </Link>
  ) : null;
  if (request.state === "failed")
    return (
      <p
        className="flex flex-wrap items-center gap-x-1.5 text-destructive text-xs"
        role="status"
      >
        <IconAlertTriangle aria-hidden className="size-3.5" />
        {bot} couldn't answer. Send it again.
      </p>
    );
  if (request.state === "waiting")
    return (
      <p
        className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground text-xs"
        role="status"
      >
        <IconSparkles
          aria-hidden
          className="size-3.5 motion-safe:animate-pulse"
        />
        {bot} is working on it.
        {conversation}
      </p>
    );
  return (
    <p
      className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground text-xs"
      role="status"
    >
      <IconSparkles aria-hidden className="size-3.5" />
      Sent to {bot}
      {request.sentByName ? ` by ${request.sentByName}` : ""}.{conversation}
    </p>
  );
}
