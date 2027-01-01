import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { OVER_THE_PANEL } from "@/components/artifacts/viewer/over-the-panel";
import { IconPlus } from "@/components/icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { onArtifactActivity, onArtifactResync } from "@/lib/artifacts/activity";
import { newCommentDraft } from "@/lib/artifacts/comments/draft";
import { createCommentThreadMutationOptions } from "@/lib/artifacts/comments/mutations";
import {
  type CommentAnchor,
  type CommentThreadFilter,
  commentKeys,
  commentThreadsQueryOptions,
} from "@/lib/artifacts/comments/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import { CommentComposer } from "./comment-composer";
import { CommentThreadCard } from "./comment-thread";
import { SendToBotButton } from "./send-to-bot";

/** What the person picked on the artifact to comment on, as the viewer hands it over. */
export type CommentSelection =
  | { kind: "text"; exact: string; prefix?: string; suffix?: string }
  | { kind: "element"; selector: string; label?: string };

export type CommentsPanelProps = {
  artifactId: string;
  /** The version on screen: a new thread is left on it, and older threads say which they were on. */
  currentVersion: number;
  /** A Bot the person may use to offer first by Send to Bot, when the viewer knows one. */
  artifactBotId?: string | null;
  /** A Bot made the artifact (it was made in a conversation): Send to Bot asks that one by default. */
  madeByBot?: boolean;
  /** What the person picked on the artifact, if anything: the next thread is left on it. */
  selection?: CommentSelection | null;
  /** The person dropped the picked words, to comment on the whole artifact. */
  onClearSelection?: () => void;
  /** A thread's quote was pressed: take the person to those words or that element. */
  onSelectAnchor?: (anchor: CommentAnchor) => void;
  /**
   * The new design's side panel: Add a comment and the open or resolved switch on one line, the box
   * to write in a dialog of its own, and the threads under them.
   */
  panel?: boolean;
};

/**
 * An artifact's comments, for the viewer's side column: a box to start a thread (on what the person
 * picked on the artifact, or the whole of it), then the threads, newest first, open or resolved.
 * Each thread can be sent to a Bot, which answers in it as "<Bot> for <person>".
 *
 * LIVE. The socket's artifactActivity says when a thread changes, from anybody (another viewer, or a
 * Bot replying), and the threads are read again; and again when the socket comes back, since what was
 * said while it was away is not sent twice.
 *
 * Only for people who open the artifact in OpenBot: the server answers anybody else not found, and a
 * viewer showing a public link or an emailed code draws no panel.
 */
export function CommentsPanel({
  artifactId,
  currentVersion,
  artifactBotId = null,
  madeByBot = false,
  selection = null,
  onClearSelection,
  onSelectAnchor,
  panel = false,
}: CommentsPanelProps) {
  const [filter, setFilter] = useState<CommentThreadFilter>("open");
  const [writing, setWriting] = useState(false);
  const threads = useQuery(commentThreadsQueryOptions(artifactId, filter));
  // The panel's switch says how many are resolved, so it reads them while the open ones show.
  const resolved = useQuery({
    ...commentThreadsQueryOptions(artifactId, "resolved"),
    enabled: panel,
  });
  const create = useMutation(createCommentThreadMutationOptions(queryClient));

  useEffect(() => {
    const again = () =>
      void queryClient.invalidateQueries({
        queryKey: commentKeys.artifact(artifactId),
      });
    const stopActivity = onArtifactActivity(artifactId, (activity) => {
      if (activity.artifactChanged.includes("comments")) again();
    });
    const stopResync = onArtifactResync(again);
    return () => {
      stopActivity();
      stopResync();
    };
  }, [artifactId]);

  const anchor: CommentAnchor | null = selection
    ? selection.kind === "text"
      ? {
          kind: "text",
          exact: selection.exact.slice(0, 1000),
          ...(selection.prefix ? { prefix: selection.prefix.slice(-64) } : {}),
          ...(selection.suffix
            ? { suffix: selection.suffix.slice(0, 64) }
            : {}),
        }
      : {
          kind: "element",
          selector: selection.selector.slice(0, 500),
          ...(selection.label ? { label: selection.label.slice(0, 200) } : {}),
        }
    : null;

  const start = async (body: string, sendToBot?: { botId?: string }) => {
    try {
      await create.mutateAsync({
        artifactId,
        version: currentVersion,
        body,
        ...(anchor ? { anchor } : {}),
        ...(sendToBot ? { sendToBot } : {}),
      });
      onClearSelection?.();
      // A new thread is open: show it, wherever the list was.
      setFilter("open");
      setWriting(false);
      return true;
    } catch {
      return false;
    }
  };

  const composer = (
    <CommentComposer
      anchor={anchor}
      draft={newCommentDraft(artifactId)}
      extra={(body, clear) => (
        <SendToBotButton
          defaultBotId={artifactBotId}
          disabled={body.trim() === "" || create.isPending}
          madeByBot={madeByBot}
          onSend={(botId) =>
            void start(body, botId ? { botId } : {}).then(
              (saved) => saved && clear(),
            )
          }
        />
      )}
      label="New comment"
      onClearAnchor={onClearSelection}
      onSubmit={(body) => start(body)}
      pending={create.isPending}
      placeholder={anchor ? "Comment on this" : "Add a comment"}
      submitLabel="Comment"
    />
  );
  const refused = create.error ? (
    <p className="text-destructive text-sm" role="alert">
      {failureSaid(create.error)}
    </p>
  ) : null;

  if (panel) {
    const resolvedCount = resolved.data?.length ?? 0;
    return (
      <section aria-label="Comments" className="artifact-comments">
        <div className="artifact-comment-controls">
          <button
            aria-haspopup="dialog"
            className="artifact-act"
            onClick={() => setWriting(true)}
            type="button"
          >
            <IconPlus aria-hidden />
            Add a comment
          </button>
          <button
            aria-pressed={filter === "resolved"}
            className="artifact-act"
            onClick={() =>
              setFilter((now) => (now === "open" ? "resolved" : "open"))
            }
            type="button"
          >
            {filter === "resolved"
              ? "Show open"
              : resolvedCount > 0
                ? `Resolved (${resolvedCount})`
                : "Resolved"}
          </button>
        </div>
        {threads.isPending ? null : threads.error ? (
          <p className="artifact-comments-said" role="alert">
            {loadFailure(
              threads.error,
              "Couldn't load the comments. Try again in a moment.",
            )}
          </p>
        ) : threads.data.length === 0 ? (
          <p className="artifact-comments-said">
            {filter === "resolved"
              ? "No resolved comments."
              : "Add a comment here or select words in the preview to discuss them."}
          </p>
        ) : (
          <div className="artifact-threads">
            {threads.data.map((thread) => (
              <CommentThreadCard
                artifactBotId={artifactBotId}
                currentVersion={currentVersion}
                key={thread.id}
                madeByBot={madeByBot}
                onSelectAnchor={onSelectAnchor}
                thread={thread}
              />
            ))}
          </div>
        )}
        <Dialog onOpenChange={setWriting} open={writing}>
          <DialogContent
            className="artifact-desk"
            overlayClassName={OVER_THE_PANEL}
          >
            <DialogHeader>
              <DialogTitle>Add a comment</DialogTitle>
              <DialogDescription className="sr-only">
                On the words you picked, or on the whole artifact.
              </DialogDescription>
            </DialogHeader>
            {composer}
            {refused}
          </DialogContent>
        </Dialog>
      </section>
    );
  }

  return (
    <section aria-label="Comments" className="flex min-w-0 flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-medium text-sm">Comments</h2>
        <Tabs
          onValueChange={(value) => setFilter(value as CommentThreadFilter)}
          value={filter}
        >
          <TabsList aria-label="Which comments">
            <TabsTrigger value="open">Open</TabsTrigger>
            <TabsTrigger value="resolved">Resolved</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      {composer}
      {refused}
      {threads.isPending ? null : threads.error ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            threads.error,
            "Couldn't load the comments. Try again in a moment.",
          )}
        </p>
      ) : threads.data.length === 0 ? (
        // One quiet line, not the app's framed empty state: beside an artifact, a box with a pattern
        // was one more surface competing with the artifact for the eye.
        <p className="px-1 text-muted-foreground text-sm">
          {filter === "resolved"
            ? "Resolved threads show here."
            : "No comments yet. Select something in the artifact to comment on it."}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {threads.data.map((thread) => (
            <CommentThreadCard
              artifactBotId={artifactBotId}
              currentVersion={currentVersion}
              key={thread.id}
              madeByBot={madeByBot}
              onSelectAnchor={onSelectAnchor}
              thread={thread}
            />
          ))}
        </div>
      )}
    </section>
  );
}
