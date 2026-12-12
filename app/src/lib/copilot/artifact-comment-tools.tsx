import { useRenderTool } from "@copilotkit/react-core/v2";
import { declinedByPerson } from "@openbot/shared/approval-outcomes";
import {
  ARTIFACT_COMMENT_REPLY_TOOL,
  ARTIFACT_COMMENT_RESOLVE_TOOL,
  ARTIFACT_COMMENT_TOOL,
  ARTIFACT_COMMENTS_READ_TOOL,
  type ArtifactCommentActionOutcome,
  type ArtifactCommentsReadOutcome,
  type ArtifactCommentToolOutcome,
} from "@openbot/shared/artifacts/comment-tools";
import { useContext } from "react";
import { z } from "zod";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { ArtifactNotice } from "@/components/artifacts/artifact-tool-cards";
import {
  ArtifactCommentActionCard,
  ArtifactCommentCard,
  ArtifactCommentsReadCard,
} from "@/components/artifacts/comments/comment-tool-cards";
import { ToolLine } from "@/components/channels/tool-line";
import { ArgumentsArrivingContext } from "@/components/gallery/streaming";

/**
 * How a Bot's work on an artifact's comments reads in a conversation: the three comment tools the
 * server answers for every Bot (shared/artifacts/comment-tools.ts), each drawn as a card of its own.
 *
 * RENDER ONLY. The tools run on the server, where the thread, its access and the audit trail are;
 * here they are drawn from the call and its answer alone, so a reopened conversation draws the same
 * cards through the transcript's ToolCallBody.
 */

const readParameters = z.object({
  artifact_id: z.string().optional(),
  thread_id: z.string().optional(),
  status: z.string().optional(),
});

const replyParameters = z.object({
  artifact_id: z.string().optional(),
  thread_id: z.string().optional(),
  body: z.string().optional(),
});

const resolveParameters = z.object({
  artifact_id: z.string().optional(),
  thread_id: z.string().optional(),
});

const actionParameters = z
  .object({
    action: z.string().optional(),
    artifact_id: z.string().optional(),
    body: z.string().optional(),
  })
  .passthrough();

/** What `openbot_artifact_comment` didn't do, by its action, as one sentence. */
function notDone(action: string | undefined): string {
  switch (action) {
    case "start":
      return "Didn't comment.";
    case "delete":
      return "Didn't delete the comment.";
    case "reopen":
      return "Didn't reopen the thread.";
    default:
      return "Didn't change the comments.";
  }
}

/**
 * One `openbot_artifact_comment` call: its card once it is done; the person's no, or OpenBot's, in one
 * sentence; and while it runs, the step's line.
 */
function CommentActionCall({
  given,
  result,
}: {
  given: { action?: string; body?: string } | undefined;
  result: unknown;
}) {
  const arriving = useContext(ArgumentsArrivingContext);
  const outcome = toolOutcome<ArtifactCommentActionOutcome>(result);
  if (outcome?.ok) return <ArtifactCommentActionCard outcome={outcome} />;
  const running = result === undefined || result === null;
  if (running)
    return (
      <ToolLine
        attempted="Comment on an artifact"
        detail={arriving ? given?.body : undefined}
        interrupted={!arriving}
        label="Commenting on an artifact"
        running={arriving}
      />
    );
  const reason = refusalOf(outcome);
  const declined = reason !== undefined && declinedByPerson(reason);
  const refused = outcome && !outcome.ok ? outcome : null;
  if (declined || refused?.unattended || refused?.refused)
    return (
      <ArtifactNotice
        sentence={`${notDone(given?.action)} ${
          declined
            ? "You declined it."
            : refused?.unattended
              ? "That only happens when you ask for it in a conversation."
              : "It isn't allowed here."
        }`}
        tone={declined ? "declined" : "blocked"}
      />
    );
  return (
    <ToolLine
      attempted="Comment on an artifact"
      detail={reason}
      failedLabel="Didn't change the comments"
      label="Commented on an artifact"
      refused
    />
  );
}

/** What the server puts before a refused call's answer (the toolkit's REFUSAL_MARKER). */
const REFUSED = "Refused.";

/**
 * A tool's answer as the server wrote it: the outcome as JSON, a refusal as `Refused.` and then its
 * JSON, or already parsed. Null for anything else.
 */
export function toolOutcome<T extends { ok: boolean }>(
  result: unknown,
): T | null {
  let value = result;
  if (typeof value === "string") {
    const text = value.trim();
    const json = text.startsWith(REFUSED)
      ? text.slice(REFUSED.length).trim()
      : text;
    try {
      value = JSON.parse(json);
    } catch {
      // A refusal the server said in words rather than JSON.
      return {
        ok: false,
        reason: text.startsWith(REFUSED) ? json || text : text,
      } as unknown as T;
    }
    // Refused, whatever the JSON after the marker says.
    if (text.startsWith(REFUSED) && typeof value === "object" && value !== null)
      value = { ...value, ok: false };
  }
  if (typeof value !== "object" || value === null || !("ok" in value))
    return null;
  return value as T;
}

function refusalOf(outcome: { ok: boolean } | null): string | undefined {
  if (!outcome || outcome.ok) return undefined;
  const reason = (outcome as { reason?: unknown }).reason;
  return typeof reason === "string" ? reason : undefined;
}

export function ArtifactCommentTools() {
  useRenderTool({
    name: ARTIFACT_COMMENTS_READ_TOOL,
    parameters: readParameters,
    render: ({ result, status }) => {
      const outcome = toolOutcome<ArtifactCommentsReadOutcome>(result);
      if (outcome?.ok) return <ArtifactCommentsReadCard outcome={outcome} />;
      const running = status !== "complete" && result === undefined;
      return (
        <ToolLine
          attempted="Read comments"
          detail={refusalOf(outcome)}
          label={running ? "Reading comments" : "Read comments"}
          refused={!running && outcome !== null && !outcome.ok}
          running={running}
        />
      );
    },
  });

  useRenderTool({
    name: ARTIFACT_COMMENT_REPLY_TOOL,
    parameters: replyParameters,
    render: ({ parameters: given, result, status }) => {
      const outcome = toolOutcome<ArtifactCommentToolOutcome>(result);
      if (outcome?.ok) return <ArtifactCommentCard outcome={outcome} />;
      const running = status !== "complete" && result === undefined;
      return (
        <ToolLine
          attempted="Reply to a comment"
          detail={running ? given?.body : refusalOf(outcome)}
          label={running ? "Replying to a comment" : "Replied to a comment"}
          refused={!running && outcome !== null && !outcome.ok}
          running={running}
        />
      );
    },
  });

  useRenderTool({
    name: ARTIFACT_COMMENT_RESOLVE_TOOL,
    parameters: resolveParameters,
    render: ({ result, status }) => {
      const outcome = toolOutcome<ArtifactCommentToolOutcome>(result);
      if (outcome?.ok) return <ArtifactCommentCard outcome={outcome} />;
      const running = status !== "complete" && result === undefined;
      return (
        <ToolLine
          attempted="Resolve a comment"
          detail={refusalOf(outcome)}
          label={running ? "Resolving a comment" : "Resolved a comment"}
          refused={!running && outcome !== null && !outcome.ok}
          running={running}
        />
      );
    },
  });

  useRenderTool({
    name: ARTIFACT_COMMENT_TOOL,
    parameters: actionParameters,
    render: ({ parameters: given, result, toolCallId }) => (
      /*
       * WHILE OPENBOT ASKS ABOUT IT, ITS CARD IS DRAWN HERE INSTEAD, with the comment as it will show;
       * the comment's own card once it is decided, as the artifact tools draw theirs.
       */
      <InlineApproval
        fallback={<CommentActionCall given={given} result={result} />}
        toolCallId={toolCallId}
      />
    ),
  });

  return null;
}
