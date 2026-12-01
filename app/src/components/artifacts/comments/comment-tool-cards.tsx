import type {
  ArtifactCommentsReadOutcome,
  ArtifactCommentToolOutcome,
} from "@openbot/shared/artifacts/comment-tools";
import { useNavigate } from "@tanstack/react-router";
import {
  IconCircleCheck,
  IconMessageCircle,
  IconMessages,
} from "@/components/icons";
import { Button } from "@/components/ui/button";

/**
 * What a Bot did with an artifact's comments, as it sits in the conversation: the card each comment
 * tool's answer draws (lib/copilot/artifact-comment-tools.tsx). The same border, fill and corners as
 * a file the Bot sent (SentFileCard), one card the width of the column, stacked for a phone.
 */

type Done = Extract<ArtifactCommentToolOutcome, { ok: true }>;
type Read = Extract<ArtifactCommentsReadOutcome, { ok: true }>;

function CardHeading({
  icon,
  title,
  artifactTitle,
  artifactId,
}: {
  icon: React.ReactNode;
  title: string;
  artifactTitle: string | null;
  artifactId: string;
}) {
  const navigate = useNavigate();
  // Opens the artifact in the panel beside the conversation (`?artifact=<id>`), as its card does.
  const open = () =>
    void navigate({
      to: ".",
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        artifact: artifactId,
        artifactVersion: undefined,
        settings: undefined,
        watch: undefined,
        details: undefined,
      }),
    } as never);
  return (
    <div className="flex items-center gap-3">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-background text-muted-foreground">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-sm">{title}</span>
        {artifactTitle ? (
          <span
            className="block truncate text-muted-foreground text-xs"
            title={artifactTitle}
          >
            {artifactTitle}
          </span>
        ) : null}
      </span>
      <Button
        aria-label={`Open ${artifactTitle ?? "the artifact"}`}
        onClick={open}
        size="sm"
        variant="outline"
      >
        Open
      </Button>
    </div>
  );
}

/** The thread's own words, quoted, so the card says which thread it was. */
function ThreadQuote({ words }: { words: string }) {
  return (
    <p className="line-clamp-2 border-border border-l-2 pl-2 text-muted-foreground text-xs">
      {words}
    </p>
  );
}

/** A Bot's reply in a thread, or its resolving one: what it said, and where the thread stands. */
export function ArtifactCommentCard({ outcome }: { outcome: Done }) {
  const replied = typeof outcome.reply === "string" && outcome.reply !== "";
  const resolved = outcome.status === "resolved";
  return (
    <figure
      aria-label={replied ? "Replied to a comment" : "Resolved a comment"}
      className="my-2 flex w-full max-w-md flex-col gap-3 rounded-xl border border-border bg-muted/40 p-3"
      data-comment-thread={outcome.threadId}
    >
      <CardHeading
        artifactId={outcome.artifactId}
        artifactTitle={outcome.artifactTitle}
        icon={
          replied ? (
            <IconMessageCircle className="size-4" />
          ) : (
            <IconCircleCheck className="size-4 text-success" />
          )
        }
        title={replied ? "Replied to a comment" : "Resolved a comment"}
      />
      {outcome.quote ? <ThreadQuote words={outcome.quote} /> : null}
      {replied ? (
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground text-xs">
            {outcome.botName ?? "The Bot"}
            {outcome.forPersonName ? ` for ${outcome.forPersonName}` : ""}
          </span>
          <p className="whitespace-pre-wrap break-words text-sm">
            {outcome.reply}
          </p>
        </div>
      ) : null}
      {replied && resolved ? (
        <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
          <IconCircleCheck aria-hidden className="size-3.5 text-success" />
          Resolved
        </p>
      ) : null}
    </figure>
  );
}

/** Most threads a read card lists before it counts the rest. */
const MOST_LISTED = 3;

/** What a Bot read of an artifact's comments: how many threads, and the first few. */
export function ArtifactCommentsReadCard({ outcome }: { outcome: Read }) {
  const count = outcome.threads.length;
  const shown = outcome.threads.slice(0, MOST_LISTED);
  const title =
    count === 0
      ? "No comments to read"
      : `Read ${count} comment ${count === 1 ? "thread" : "threads"}`;
  return (
    <figure
      aria-label={title}
      className="my-2 flex w-full max-w-md flex-col gap-3 rounded-xl border border-border bg-muted/40 p-3"
    >
      <CardHeading
        artifactId={outcome.artifactId}
        artifactTitle={outcome.artifactTitle}
        icon={<IconMessages className="size-4" />}
        title={title}
      />
      {shown.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {shown.map((thread) => {
            const first = thread.comments[0];
            return (
              <li className="flex flex-col gap-1" key={thread.id}>
                {thread.quote ? <ThreadQuote words={thread.quote} /> : null}
                {first ? (
                  <p className="line-clamp-2 text-sm">
                    <span className="font-medium">{first.author}: </span>
                    {first.body}
                  </p>
                ) : null}
                <span className="text-muted-foreground text-xs">
                  {thread.comments.length}{" "}
                  {thread.comments.length === 1 ? "comment" : "comments"} · v
                  {thread.version}
                  {thread.status === "resolved" ? " · Resolved" : ""}
                  {thread.sentToYou ? " · Sent to this Bot" : ""}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {count > MOST_LISTED ? (
        <p className="text-muted-foreground text-xs">
          And {count - MOST_LISTED} more.
        </p>
      ) : null}
    </figure>
  );
}
