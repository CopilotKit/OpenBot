/**
 * The Bot tools for comments on artifacts, which the server answers for every Bot: one OpenBot runs
 * and one connected over plain AG-UI alike. The server registers them under these names and the app
 * draws each call with a card of its own, live and after a reload, so both read the names from here.
 *
 * A Bot reads any thread on an artifact the person it works for may view. It replies to and
 * resolves only a thread somebody sent to it ("Send to Bot"), and its reply shows as
 * "<Bot> for <person>", the person who sent it.
 */

export const ARTIFACT_COMMENTS_READ_TOOL = "artifact_comments_read";
export const ARTIFACT_COMMENT_REPLY_TOOL = "artifact_comment_reply";
export const ARTIFACT_COMMENT_RESOLVE_TOOL = "artifact_comment_resolve";

export const ARTIFACT_COMMENT_TOOLS = [
  ARTIFACT_COMMENTS_READ_TOOL,
  ARTIFACT_COMMENT_REPLY_TOOL,
  ARTIFACT_COMMENT_RESOLVE_TOOL,
] as const;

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
        comments: { author: string; body: string; at: string }[];
      }[];
    }
  | { ok: false; reason: string };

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
