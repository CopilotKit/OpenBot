import { queries } from "./queries";
import { useLoad } from "./use-load";

/**
 * How many things wait on the person, which is what Notifications lists (app/approvals.tsx): what their Bots asked to
 * approve, the questions they asked, what the Bots' check-ins found, and the tasks that wait on the person. The
 * Notifications tab's badge. It shares Notifications' own reads (./queries.ts), so the two never differ and it costs
 * nothing of its own: they are read again when the socket says what waits on the person changed, when Notifications
 * is pulled, and when the app comes back to the front. A count that fails to read keeps the last one.
 */
export function useWaitingCount(enabled: boolean): number {
  const inbox = useLoad(queries.approvalInbox(), enabled);
  const items = useLoad(queries.checkIns(), enabled);
  const tasks = useLoad(queries.waitingTasks(), enabled);
  if (!enabled) return 0;
  return (
    (inbox.data?.requests.filter((request) => request.status === "pending")
      .length ?? 0) +
    (inbox.data?.questions.length ?? 0) +
    (items.data?.length ?? 0) +
    (tasks.data?.length ?? 0)
  );
}
