import { queryOptions } from "@tanstack/react-query";
import { listArtifactCommentThreads } from "@/lib/api/generated/artifact-comments/artifact-comments";
import type {
  ArtifactComment,
  ArtifactCommentAnchor,
  ArtifactCommentAuthor,
  ArtifactCommentBotRequest,
  ArtifactCommentThread,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

/**
 * An artifact's comment threads (api/openapi/artifact-comments.yaml), read through the generated
 * client. The server decides who may resolve a thread (`canResolve`) and delete a comment
 * (`canDelete`); the panel draws those flags and never works them out itself.
 */

export type CommentThread = ArtifactCommentThread;
export type Comment = ArtifactComment;
export type CommentAuthor = ArtifactCommentAuthor;
export type CommentAnchor = ArtifactCommentAnchor;
export type CommentBotRequest = ArtifactCommentBotRequest;

/** Which threads a list shows. */
export type CommentThreadFilter = "open" | "resolved" | "all";

export const commentKeys = {
  all: ["artifact-comments"] as const,
  /** Every list of one artifact's threads, whatever its filter: what a change to the artifact reads again. */
  artifact: (artifactId: string) => ["artifact-comments", artifactId] as const,
  list: (artifactId: string, status: CommentThreadFilter) =>
    ["artifact-comments", artifactId, "list", { status }] as const,
};

/** Most threads read for one panel: the list is read page by page until there are no more. */
const MOST_PAGES = 20;

/** Every thread of the artifact the filter keeps, newest first, each with all its comments. */
export function commentThreadsQueryOptions(
  artifactId: string,
  status: CommentThreadFilter = "open",
) {
  return queryOptions({
    queryKey: commentKeys.list(artifactId, status),
    queryFn: async ({ signal }): Promise<CommentThread[]> => {
      const threads: CommentThread[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MOST_PAGES; page += 1) {
        const answer = await listArtifactCommentThreads(
          organizationId(),
          artifactId,
          { status, limit: 100, ...(cursor ? { cursor } : {}) },
          { signal, fallback: "Couldn't load the comments." },
        );
        threads.push(...answer.threads);
        if (!answer.nextCursor) break;
        cursor = answer.nextCursor;
      }
      return threads;
    },
  });
}

/** How a comment's author is named: a person by name, a Bot as "<Bot> for <person>". */
export function authorName(author: CommentAuthor): string {
  const person = author.name?.trim() || "Someone";
  if (author.kind === "bot")
    return `${author.botName?.trim() || "A Bot"} for ${person}`;
  return person;
}
