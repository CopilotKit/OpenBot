import { queryOptions } from "@tanstack/react-query";
import {
  type ApprovalQueueData,
  type ApprovalRequest,
  approvalQueueOptions,
} from "@/lib/approvals";

/** A question a Bot asked the person, as the inbox holds it. */
export type PersonQuestion = ApprovalQueueData["questions"][number];

/**
 * One thing a conversation's Bot waits on the person for, as the decision dock shows it: an action
 * to allow, or a question to answer. Each is answered by its id, through the dock alone.
 *
 * `version` is which version of it this is. A request that changes is a new decision: a reply begun
 * to the old one is never sent to it, and Later on the old one doesn't hold. Until the server says a
 * version, a request's is when it was asked, which never changes, so each is its first version.
 */
export type DockRequest =
  | {
      kind: "approval";
      id: string;
      version: string;
      botId: string;
      createdAt: string;
      approval: ApprovalRequest;
    }
  | {
      kind: "question";
      id: string;
      version: string;
      botId: string;
      createdAt: string;
      question: PersonQuestion;
    };

/**
 * The requests waiting on the person in one conversation, oldest first, from the inbox: every
 * approval still pending there, and every question its Bots asked there. Nothing that waits is left
 * out, and nothing answered stays.
 */
export function requestsIn(
  inbox: ApprovalQueueData | undefined,
  threadId: string,
  conversationId: string,
): DockRequest[] {
  if (!inbox) return [];
  const approvals: DockRequest[] = inbox.requests
    .filter(
      (request) =>
        request.status === "pending" && request.action.threadId === threadId,
    )
    .map((approval) => ({
      kind: "approval",
      id: approval.id,
      version: approval.createdAt,
      botId: approval.action.botId,
      createdAt: approval.createdAt,
      approval,
    }));
  const questions: DockRequest[] = inbox.questions
    .filter(
      (question) =>
        question.threadId === threadId ||
        (question.channelId !== undefined &&
          question.channelId === conversationId),
    )
    .map((question) => ({
      kind: "question",
      id: question.id,
      version: question.createdAt,
      botId: question.conversationBotId ?? question.botId,
      createdAt: question.createdAt,
      question,
    }));
  return [...approvals, ...questions].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  );
}

/** {@link requestsIn} as a read: the inbox, read on the server's word, narrowed to one conversation. */
export const conversationRequestsQueryOptions = (
  threadId: string,
  conversationId: string,
) =>
  queryOptions({
    ...approvalQueueOptions(),
    select: (inbox: ApprovalQueueData) =>
      requestsIn(inbox, threadId, conversationId),
  });
