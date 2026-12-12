import {
  ARTIFACT_COMMENT_TOOL,
  ARTIFACT_COMMENT_TOOL_REF,
  type ArtifactCommentAuthorWire,
} from "@openbot/shared/artifacts/comment-tools";
import type { SettingsApprovalBody } from "@/components/settings-tools/registry";
import { SettingsChangeRows } from "@/components/settings-tools/settings-change-card";
import { CommentPreview } from "./comment-tool-cards";

/**
 * What the approval card shows while a Bot waits to comment for the person: the comment as it will
 * appear in the artifact's comments ("<Bot> for <person>", where it points, its words), or the comment
 * it would delete, struck through. A reopen, which changes only where a thread stands, shows the
 * shared before-and-after rows.
 *
 * Drawn from the preview the server built (`target.change`), which is what the person approves: the
 * same comment the tool then writes.
 */

type Previewed = {
  body: string;
  quote: string | null;
  author: ArtifactCommentAuthorWire;
};

/** The comment a preview's side names, or null when it names none. */
function previewedComment(side: unknown): Previewed | null {
  if (!side || typeof side !== "object") return null;
  const comment = (side as { comment?: unknown }).comment;
  if (!comment || typeof comment !== "object") return null;
  const { body, quote, author } = comment as Record<string, unknown>;
  if (typeof body !== "string" || !author || typeof author !== "object")
    return null;
  const who = author as Record<string, unknown>;
  if (typeof who.personId !== "string") return null;
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  return {
    body,
    quote: text(quote),
    author: {
      kind: who.kind === "bot" ? "bot" : "person",
      personId: who.personId,
      name: text(who.name),
      image: text(who.image),
      botId: text(who.botId),
      botName: text(who.botName),
    },
  };
}

const CommentApprovalBody: SettingsApprovalBody = ({ change }) => {
  const written = previewedComment(change.after);
  const deleted = written ? null : previewedComment(change.before);
  const shown = written ?? deleted;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">{change.summary}</p>
      {shown ? (
        <CommentPreview
          author={shown.author}
          body={shown.body}
          quote={shown.quote}
          struck={deleted !== null}
        />
      ) : (
        <SettingsChangeRows change={change} state="waiting" />
      )}
    </div>
  );
};

/** The comment tool's own approval body, by the ref its approval names it by; null for any other. */
export function commentApprovalBodyFor(
  toolRef: string,
): { tool: string; Body: SettingsApprovalBody } | null {
  return toolRef === ARTIFACT_COMMENT_TOOL_REF
    ? { tool: ARTIFACT_COMMENT_TOOL, Body: CommentApprovalBody }
    : null;
}
