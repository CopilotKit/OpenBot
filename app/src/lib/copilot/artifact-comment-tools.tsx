import { useRenderTool } from "@copilotkit/react-core/v2";
import {
  ARTIFACT_COMMENT_REPLY_TOOL,
  ARTIFACT_COMMENT_RESOLVE_TOOL,
  ARTIFACT_COMMENTS_READ_TOOL,
  type ArtifactCommentsReadOutcome,
  type ArtifactCommentToolOutcome,
} from "@openbot/shared/artifacts/comment-tools";
import { z } from "zod";
import {
  ArtifactCommentCard,
  ArtifactCommentsReadCard,
} from "@/components/artifacts/comments/comment-tool-cards";
import { ToolLine } from "@/components/channels/tool-line";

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

/** A tool's answer as the server wrote it: JSON text, or already parsed. Null for anything else. */
export function toolOutcome<T extends { ok: boolean }>(
  result: unknown,
): T | null {
  let value = result;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      // A refusal the server said in words rather than JSON.
      return { ok: false, reason: value } as unknown as T;
    }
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

  return null;
}
