import { useQuery } from "@tanstack/react-query";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { approvalQueueOptions } from "@/lib/approvals";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";

/**
 * The approvals waiting on the person that are filed under this conversation but were asked in a run
 * of its Bot's that has no conversation of its own: what the Chief of Staff's look asked while it
 * looked across the person's Bots. Each is the same card a conversation draws for its own steps
 * (`InlineApproval`), from the same inbox, so answering it here is the one answer.
 *
 * WHICH ARE FILED HERE: the Tasks list says, by each approval's conversation (`conversationId`, which
 * the server gives a look's approvals as the Chief of Staff's conversation), and the inbox holds the
 * request. One asked in this conversation's own thread is drawn by its step in the transcript, not
 * here, so nothing is drawn twice.
 *
 * Found in dogfooding (18 Dec 2026): the morning brief named eight approvals the look had asked, and
 * none could be opened, because no page drew them. As a scheduled run's asks are answered in a chat of
 * its own in ChatGPT's tasks and Grok's automations, they are answered in the Chief of Staff's.
 */
export function FiledApprovals({
  channelId,
  threadId,
}: {
  channelId: string;
  threadId: string;
}) {
  const list = useQuery(tasksListQueryOptions());
  const inbox = useQuery(approvalQueueOptions());
  const filed = new Set(
    (list.data?.entries ?? []).flatMap((entry) =>
      entry.kind === "approval" &&
      entry.state === "needs_you" &&
      entry.conversationId === channelId
        ? [entry.sourceId]
        : [],
    ),
  );
  const calls = (inbox.data?.requests ?? []).flatMap((request) =>
    request.status === "pending" &&
    filed.has(request.id) &&
    request.action.threadId !== threadId &&
    request.action.toolCallId
      ? [request.action.toolCallId]
      : [],
  );
  if (calls.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 pb-2" data-slot="filed-approvals">
      {calls.map((call) => (
        <InlineApproval fallback={null} key={call} toolCallId={call} />
      ))}
    </div>
  );
}
