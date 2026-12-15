/**
 * The Bot tools for comments on artifacts, which the server answers for every Bot: one OpenBot runs
 * and one connected over plain AG-UI alike. The server registers them under these names and the app
 * draws each call with a card of its own, live and after a reload, so both read the names from here.
 *
 * A Bot reads any thread on an artifact the person it works for may view. It replies to and
 * resolves only a thread somebody sent to it ("Send to Bot"), and its reply shows as
 * "<Bot> for <person>", the person who sent it.
 *
 * `openbot_artifact_comment` does the rest of what the comments panel does, when the person asks: start
 * a thread (shown as "<Bot> for <person>"), delete one of the person's own comments, and reopen a
 * resolved thread. Each asks the person first, and a delete asks every time.
 */
import { z } from "zod";

export const ARTIFACT_COMMENTS_READ_TOOL = "artifact_comments_read";
export const ARTIFACT_COMMENT_REPLY_TOOL = "artifact_comment_reply";
export const ARTIFACT_COMMENT_RESOLVE_TOOL = "artifact_comment_resolve";
/**
 * Start a comment thread, delete a comment, or reopen a thread, for the person. Named in OpenBot's own
 * namespace, as every tool added since the rule is (shared/tests/own-tool-namespace.test.ts).
 */
export const ARTIFACT_COMMENT_TOOL = "openbot_artifact_comment";

export const ARTIFACT_COMMENT_TOOLS = [
  ARTIFACT_COMMENTS_READ_TOOL,
  ARTIFACT_COMMENT_REPLY_TOOL,
  ARTIFACT_COMMENT_RESOLVE_TOOL,
  ARTIFACT_COMMENT_TOOL,
] as const;

/** The approval gate's tool ref for `openbot_artifact_comment`, which the card is titled from. */
export const ARTIFACT_COMMENT_TOOL_REF = `artifacts/${ARTIFACT_COMMENT_TOOL}`;

/** What `openbot_artifact_comment` does, one action at a time. */
export const ARTIFACT_COMMENT_ACTIONS = ["start", "delete", "reopen"] as const;

export type ArtifactCommentAction = (typeof ARTIFACT_COMMENT_ACTIONS)[number];

const commentArtifactId = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe("The artifact's id.");

/**
 * `openbot_artifact_comment`'s arguments: the comments panel's own operations, one per action
 * (`createArtifactCommentThread`, `deleteArtifactComment`, `reopenArtifactCommentThread`). Each
 * argument says which action takes it; the server refuses one an action needs and was not sent.
 */
export const artifactCommentParameters = z
  .object({
    action: z
      .enum(ARTIFACT_COMMENT_ACTIONS)
      .describe(
        "start: leave a new comment on the artifact, shown as yours for the person. delete: delete one of the person's own comments (deleting a thread's only comment deletes the thread). reopen: open a resolved thread again.",
      ),
    artifact_id: commentArtifactId,
    body: z
      .string()
      .trim()
      .min(1)
      .max(4000)
      .optional()
      .describe("start only: the comment, as Markdown, in the person's words."),
    quote: z
      .string()
      .trim()
      .min(1)
      .max(1000)
      .optional()
      .describe(
        "start only: the exact words in the artifact the comment is about, copied character for character. Leave it out for a comment on the whole artifact.",
      ),
    thread_id: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "delete and reopen: the thread's id, from artifact_comments_read.",
      ),
    comment_id: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "delete only: the comment's id, from artifact_comments_read. Only a comment marked canDelete can be.",
      ),
  })
  .strict();

export type ArtifactCommentToolName = (typeof ARTIFACT_COMMENT_TOOLS)[number];

/** What each tool tells the model. Text for the model, not for a person. */
export const ARTIFACT_COMMENT_TOOL_DESCRIPTIONS: Record<
  ArtifactCommentToolName,
  string
> = {
  [ARTIFACT_COMMENTS_READ_TOOL]: [
    "Read the comment threads people left on an artifact: each thread's comments, the version it was",
    "left on, the text or element it points at, whether it is resolved, and whether it was sent to you.",
    "Pass thread_id to read one thread. Open threads only unless status says otherwise.",
  ].join(" "),
  [ARTIFACT_COMMENT_REPLY_TOOL]: [
    "Reply in a comment thread on an artifact that a person sent to you. Your reply shows as yours, on",
    "behalf of the person who sent it. Make the change they asked for first (artifact_edit and the other",
    "artifact tools), then reply saying what you changed, in a sentence or two. Only threads sent to you",
    "accept a reply.",
  ].join(" "),
  [ARTIFACT_COMMENT_RESOLVE_TOOL]: [
    "Resolve a comment thread on an artifact that a person sent to you, once what it asked for is done",
    "or needs nothing. Reply first, so they see what you did. Never resolve a thread to tidy up feedback",
    "you did not act on.",
  ].join(" "),
  [ARTIFACT_COMMENT_TOOL]: [
    "Comment on an artifact for the person you work for, as its comments panel does: start a new thread",
    "(it shows as yours, for them), delete one of their own comments, or reopen a resolved thread. Use it",
    "only when the person asks. Read the threads with artifact_comments_read first for a thread's or a",
    "comment's id. OpenBot asks the person before anything changes, and a delete asks every time, so don't",
    "ask them first. To answer a thread somebody sent you, use artifact_comment_reply.",
  ].join(" "),
};

/** The result `artifact_comment_reply` and `artifact_comment_resolve` answer, which the card draws. */
export type ArtifactCommentToolOutcome =
  | {
      ok: true;
      artifactId: string;
      artifactTitle: string | null;
      threadId: string;
      status: "open" | "resolved";
      /** The thread's first words, so the card can say which thread. */
      quote: string;
      /** The reply just written; absent on a resolve. */
      reply?: string;
      botName: string | null;
      forPersonName: string | null;
    }
  | { ok: false; reason: string };

/** The result `artifact_comments_read` answers, which the card draws. */
export type ArtifactCommentsReadOutcome =
  | {
      ok: true;
      artifactId: string;
      artifactTitle: string | null;
      threads: {
        id: string;
        status: string;
        version: number;
        quote: string | null;
        sentToYou: boolean;
        comments: {
          /** The comment's id, for `openbot_artifact_comment`'s delete. Absent from older answers. */
          id?: string;
          author: string;
          body: string;
          at: string;
          /** Whether the person you work for wrote it, and so may delete it. */
          canDelete?: boolean;
        }[];
      }[];
    }
  | { ok: false; reason: string };

/**
 * Who wrote a comment, as the comments panel draws it (the API's `ArtifactCommentAuthor`): a person,
 * or a Bot for the person it wrote for, shown "<Bot> for <person>".
 */
export type ArtifactCommentAuthorWire = {
  kind: "person" | "bot";
  personId: string;
  name: string | null;
  image: string | null;
  botId: string | null;
  botName: string | null;
};

/**
 * What `openbot_artifact_comment` answers, which its card draws: the thread's first comment as it now
 * shows, or for a delete, the comment that went and whether its thread went with it.
 */
export type ArtifactCommentActionOutcome =
  | {
      ok: true;
      action: "start" | "reopen" | "delete";
      artifactId: string;
      artifactTitle: string | null;
      threadId: string;
      /** The thread's state now; "deleted" when a delete took its only comment and the thread with it. */
      status: "open" | "resolved" | "deleted";
      /** The words the thread points at, when it points at some. */
      quote: string | null;
      /** The comment the card shows: on a start, the one written; on a delete, the one deleted. */
      comment: { id: string; body: string; author: ArtifactCommentAuthorWire };
    }
  | { ok: false; reason: string; refused?: true; unattended?: true };

/**
 * What the approval card asks for `openbot_artifact_comment`, from its arguments and the artifact its
 * preview names: "comment on “Q4 launch plan”", "delete your comment on “Q4 launch plan”", "reopen a
 * comment thread on “Q4 launch plan”".
 */
export function artifactCommentAsk(args: unknown, target: unknown): string {
  const action =
    args && typeof args === "object"
      ? (args as { action?: unknown }).action
      : undefined;
  const artifact =
    target && typeof target === "object"
      ? (target as { artifact?: { title?: unknown } }).artifact
      : undefined;
  const title =
    typeof artifact?.title === "string" && artifact.title.trim()
      ? `“${artifact.title.trim()}”`
      : "an artifact";
  switch (action) {
    case "start":
      return `comment on ${title}`;
    case "delete":
      return `delete your comment on ${title}`;
    case "reopen":
      return `reopen a comment thread on ${title}`;
    default:
      return `change the comments on ${title}`;
  }
}

/**
 * The words a Bot is sent when a person sends it a thread: the thread is named by id so the Bot reads
 * it with its tools. Text for the model.
 */
export function sendToBotInstruction(input: {
  artifactId: string;
  artifactTitle: string | null;
  threadId: string;
  personName: string | null;
}): string {
  const who = input.personName ?? "A person";
  const what = input.artifactTitle
    ? `the artifact "${input.artifactTitle}"`
    : "an artifact";
  return [
    `${who} sent you a comment thread on ${what} (artifact_id ${input.artifactId}, thread_id ${input.threadId}).`,
    `Read it with ${ARTIFACT_COMMENTS_READ_TOOL}, do what it asks (change the artifact with the artifact tools if it asks for a change),`,
    `then answer in the thread with ${ARTIFACT_COMMENT_REPLY_TOOL}, and resolve it with ${ARTIFACT_COMMENT_RESOLVE_TOOL} when it is done.`,
  ].join(" ");
}
