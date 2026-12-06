import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  createArtifactComment,
  createArtifactCommentThread,
  deleteArtifactComment,
  reopenArtifactCommentThread,
  resolveArtifactCommentThread,
  sendArtifactCommentThreadToBot,
} from "@/lib/api/generated/artifact-comments/artifact-comments";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import {
  type CommentAnchor,
  type CommentThread,
  type CommentThreadFilter,
  commentKeys,
} from "./queries";

const FALLBACK = "Couldn't save the comment. Try again.";

/** Every list of the artifact's threads read again behind the screen: the write is already done. */
function refreshComments(queryClient: QueryClient, artifactId: string) {
  inBackground(
    queryClient.invalidateQueries({
      queryKey: commentKeys.artifact(artifactId),
    }),
  );
}

/** Whether a list with this filter holds a thread in this state. */
const holds = (filter: CommentThreadFilter, thread: CommentThread) =>
  filter === "all" ||
  (filter === "resolved") === (thread.status === "resolved");

/**
 * A thread as the server just answered it, in each list of the artifact's threads (newest first)
 * whose filter keeps it, and out of each that doesn't: the panel draws it at once, before every list
 * is read again behind the screen.
 */
function putThread(queryClient: QueryClient, thread: CommentThread) {
  for (const filter of ["open", "resolved", "all"] as const)
    queryClient.setQueryData<CommentThread[]>(
      commentKeys.list(thread.artifactId, filter),
      (threads) => {
        if (!threads) return threads;
        const others = threads.filter((one) => one.id !== thread.id);
        if (!holds(filter, thread)) return others;
        return threads.some((one) => one.id === thread.id)
          ? threads.map((one) => (one.id === thread.id ? thread : one))
          : [thread, ...others];
      },
    );
  refreshComments(queryClient, thread.artifactId);
}

export type NewCommentThreadInput = {
  artifactId: string;
  version: number;
  body: string;
  anchor?: CommentAnchor;
  /** Hand it to a Bot at once: the artifact's own when `botId` is left out. */
  sendToBot?: { botId?: string };
};

export function createCommentThreadMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: NewCommentThreadInput): Promise<CommentThread> =>
      createArtifactCommentThread(
        organizationId(),
        input.artifactId,
        {
          version: input.version,
          body: input.body.trim(),
          ...(input.anchor ? { anchor: input.anchor } : {}),
          ...(input.sendToBot ? { sendToBot: input.sendToBot } : {}),
        },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: (thread) => putThread(queryClient, thread),
  });
}

export function replyToCommentThreadMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      artifactId: string;
      threadId: string;
      body: string;
    }): Promise<CommentThread> =>
      createArtifactComment(
        organizationId(),
        variables.artifactId,
        variables.threadId,
        { body: variables.body.trim() },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: (thread) => putThread(queryClient, thread),
  });
}

export function deleteCommentMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      artifactId: string;
      threadId: string;
      commentId: string;
    }): Promise<void> =>
      deleteArtifactComment(
        organizationId(),
        variables.artifactId,
        variables.threadId,
        variables.commentId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't delete the comment. Try again." },
      ),
    // Out of its thread once the server has deleted it, and a thread left with none goes too.
    onSuccess: (_answer, { artifactId, threadId, commentId }) => {
      queryClient.setQueriesData<CommentThread[]>(
        { queryKey: commentKeys.artifact(artifactId) },
        (threads) =>
          threads?.flatMap((thread) => {
            if (thread.id !== threadId) return [thread];
            const comments = thread.comments.filter(
              (comment) => comment.id !== commentId,
            );
            return comments.length > 0 ? [{ ...thread, comments }] : [];
          }),
      );
      refreshComments(queryClient, artifactId);
    },
  });
}

/** Resolve a thread, or open a resolved one again. */
export function setCommentThreadResolvedMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (variables: {
      artifactId: string;
      threadId: string;
      resolved: boolean;
    }): Promise<CommentThread> =>
      (variables.resolved
        ? resolveArtifactCommentThread
        : reopenArtifactCommentThread)(
        organizationId(),
        variables.artifactId,
        variables.threadId,
        { "Idempotency-Key": idempotencyKey() },
        {
          fallback: variables.resolved
            ? "Couldn't resolve the comment. Try again."
            : "Couldn't reopen the comment. Try again.",
        },
      ),
    onSuccess: (thread) => putThread(queryClient, thread),
  });
}

/** Hand a thread to a Bot: the artifact's own when `botId` is left out. */
export function sendCommentThreadToBotMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (variables: {
      artifactId: string;
      threadId: string;
      botId?: string;
    }): Promise<CommentThread> =>
      sendArtifactCommentThreadToBot(
        organizationId(),
        variables.artifactId,
        variables.threadId,
        variables.botId ? { botId: variables.botId } : {},
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't send this to the Bot. Try again." },
      ),
    onSuccess: (thread) => putThread(queryClient, thread),
  });
}
