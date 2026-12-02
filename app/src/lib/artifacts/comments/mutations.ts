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
import { type CommentAnchor, type CommentThread, commentKeys } from "./queries";

const FALLBACK = "Couldn't save the comment. Try again.";

function invalidateComments(queryClient: QueryClient, artifactId: string) {
  return queryClient.invalidateQueries({
    queryKey: commentKeys.artifact(artifactId),
  });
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
    onSuccess: (thread) => invalidateComments(queryClient, thread.artifactId),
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
    onSuccess: (thread) => invalidateComments(queryClient, thread.artifactId),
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
    onSuccess: (_answer, variables) =>
      invalidateComments(queryClient, variables.artifactId),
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
    onSuccess: (thread) => invalidateComments(queryClient, thread.artifactId),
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
    onSuccess: (thread) => invalidateComments(queryClient, thread.artifactId),
  });
}
