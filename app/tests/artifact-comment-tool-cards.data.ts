import type { Message } from "@ag-ui/core";
import { DECLINED_BY_PERSON } from "@openbot/shared/approval-outcomes";
import {
  ARTIFACT_COMMENT_TOOL,
  type ArtifactCommentActionOutcome,
  type ArtifactCommentAuthorWire,
} from "@openbot/shared/artifacts/comment-tools";
import { PLAN } from "./artifact-tool-cards.data";

/**
 * `openbot_artifact_comment` calls and the answers the server writes for them, shaped exactly as
 * shared/artifacts/comment-tools.ts defines them. A refusal comes behind the refusal marker, as the
 * server sends it. Shared by the transcript test and the browser fixture that photographs every card.
 */

/** The Bot, writing for Dana: what the comments panel shows as "Scout for Dana Whitfield". */
export const COMMENT_AUTHOR: ArtifactCommentAuthorWire = {
  kind: "bot",
  personId: "person-dana",
  name: "Dana Whitfield",
  image: null,
  botId: "personal-assistant",
  botName: "Scout",
};

export type CommentCase = {
  key: string;
  tool: string;
  args: Record<string, unknown>;
  answer: ArtifactCommentActionOutcome | string | undefined;
};

const QUOTE = "Ship onboarding v2.";
const BODY = "Can we move this to the first week?";
const THREAD = "thr_6c2e";

const refused = (outcome: ArtifactCommentActionOutcome) =>
  `Refused. ${JSON.stringify(outcome)}`;

export const COMMENT_CASES = {
  started: {
    key: "comment-started",
    tool: ARTIFACT_COMMENT_TOOL,
    args: { action: "start", artifact_id: PLAN.id, body: BODY, quote: QUOTE },
    answer: {
      ok: true,
      action: "start",
      artifactId: PLAN.id,
      artifactTitle: PLAN.title,
      threadId: THREAD,
      status: "open",
      quote: QUOTE,
      comment: { id: "cmt_1", body: BODY, author: COMMENT_AUTHOR },
    },
  },
  deleted: {
    key: "comment-deleted",
    tool: ARTIFACT_COMMENT_TOOL,
    args: {
      action: "delete",
      artifact_id: PLAN.id,
      thread_id: THREAD,
      comment_id: "cmt_1",
    },
    answer: {
      ok: true,
      action: "delete",
      artifactId: PLAN.id,
      artifactTitle: PLAN.title,
      threadId: THREAD,
      status: "deleted",
      quote: QUOTE,
      comment: { id: "cmt_1", body: BODY, author: COMMENT_AUTHOR },
    },
  },
  reopened: {
    key: "comment-reopened",
    tool: ARTIFACT_COMMENT_TOOL,
    args: { action: "reopen", artifact_id: PLAN.id, thread_id: THREAD },
    answer: {
      ok: true,
      action: "reopen",
      artifactId: PLAN.id,
      artifactTitle: PLAN.title,
      threadId: THREAD,
      status: "open",
      quote: QUOTE,
      comment: {
        id: "cmt_0",
        body: "The date here is wrong.",
        author: {
          kind: "person",
          personId: "person-sam",
          name: "Sam Okafor",
          image: null,
          botId: null,
          botName: null,
        },
      },
    },
  },
  deleteUnattended: {
    key: "comment-delete-unattended",
    tool: ARTIFACT_COMMENT_TOOL,
    args: {
      action: "delete",
      artifact_id: PLAN.id,
      thread_id: THREAD,
      comment_id: "cmt_1",
    },
    answer: refused({
      ok: false,
      refused: true,
      unattended: true,
      reason:
        "Deleting a comment can't be undone, so it only happens when you ask for it in a conversation. Nobody asked for it here, so it wasn't deleted.",
    }),
  },
  declined: {
    key: "comment-declined",
    tool: ARTIFACT_COMMENT_TOOL,
    args: { action: "start", artifact_id: PLAN.id, body: BODY },
    answer: refused({ ok: false, refused: true, reason: DECLINED_BY_PERSON }),
  },
} satisfies Record<string, CommentCase>;

/** A turn: the person's ask, then each call and its stored answer (none for a call still running). */
export function commentTurn(
  cases: CommentCase[],
  asked = "Comment on the plan for me.",
  prefix = "",
): Message[] {
  return [
    { id: `${prefix}u1`, role: "user", content: asked },
    ...cases.flatMap((call, index): Message[] => {
      const id = `${prefix}call-${call.key}-${index}`;
      const content =
        call.answer === undefined
          ? undefined
          : typeof call.answer === "string"
            ? call.answer
            : JSON.stringify(call.answer);
      return [
        {
          id: `${prefix}a-${call.key}-${index}`,
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id,
              type: "function",
              function: {
                name: call.tool,
                arguments: JSON.stringify(call.args),
              },
            },
          ],
        },
        ...(content === undefined
          ? []
          : [
              {
                id: `${prefix}t-${call.key}-${index}`,
                role: "tool" as const,
                toolCallId: id,
                content,
              },
            ]),
      ];
    }),
  ];
}
