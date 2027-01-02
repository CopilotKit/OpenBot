import { useCopilotChatConfiguration } from "@copilotkit/react-core/v2";
import { useQuery } from "@tanstack/react-query";
import {
  type ApprovalRequest,
  approvalQueueOptions,
  conversationApprovalsQueryOptions,
} from "@/lib/approvals";
import {
  type SkippedStep,
  skippedStep,
  skippedStepNow,
} from "@/lib/requests/skipped-step";

/**
 * The requests a conversation's cards and answered lines are drawn from: the inbox, and the
 * conversation's own list.
 *
 * The inbox is read again when the server says it changed, so a decision made on the Approvals page
 * shows here too, but it keeps only the person's last hundred, across every conversation. In an older
 * conversation those were all elsewhere and its answered lines never showed. The conversation's own
 * list reaches back past them. Where both hold a request, the inbox's copy is the newer.
 */
export function useRequestsHere(enabled = true): ApprovalRequest[] {
  const inbox = useQuery({ ...approvalQueueOptions(), enabled });
  // The conversation this is drawn in, where it is drawn in one.
  const threadId = useCopilotChatConfiguration()?.threadId;
  const here = useQuery({
    ...conversationApprovalsQueryOptions(threadId ?? ""),
    enabled: enabled && Boolean(threadId),
  });
  const recent = inbox.data?.requests ?? [];
  const known = new Set(recent.map((request) => request.id));
  return [
    ...recent,
    ...(here.data ?? []).filter((request) => !known.has(request.id)),
  ];
}

/**
 * The approval the person was asked for one tool call, waiting or decided, or undefined when the
 * call asked nothing (or the call isn't known). Read from the same lists its approval card is drawn
 * from, so the two never disagree about what was asked.
 */
export function useApprovalOfCall(
  toolCallId: string | undefined,
): ApprovalRequest | undefined {
  const requests = useRequestsHere(Boolean(toolCallId));
  return toolCallId
    ? requests.find((request) => request.action.toolCallId === toolCallId)
    : undefined;
}

/**
 * Where a call the Bot skipped for the person stands now, from the approval it asked, or undefined
 * when its answer isn't a skip. Read again whenever the server says approvals changed, so a step the
 * person allows later reads done, or not done with why, live and after a reload
 * (lib/requests/skipped-step.ts).
 */
export function useSkippedStep(
  result: unknown,
  toolCallId: string | undefined,
): (SkippedStep & { approval?: ApprovalRequest }) | undefined {
  const skipped = skippedStep(result);
  const approval = useApprovalOfCall(skipped ? toolCallId : undefined);
  return skipped
    ? { ...skippedStepNow(approval), ...(approval ? { approval } : {}) }
    : undefined;
}
