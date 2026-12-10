import { offers } from "./proactivity-contracts";
import { queries } from "./queries";
import { buildTaskList, type TaskList } from "./task-list";
import { useLoad } from "./use-load";

/**
 * The Tasks tab's list and the reads it is built from, shared by the tab and its badge (./waiting-count.ts) so the two
 * always agree. Every read is one the screens already share (./queries.ts), read again when the socket says what waits
 * on the person changed, on a pull, and when the app comes back to the front.
 */
export function useTaskList(enabled: boolean) {
  const deployment = useLoad(queries.deployment(), enabled);
  const inbox = useLoad(queries.approvalInbox(), enabled);
  const items = useLoad(queries.checkIns(), enabled);
  const tasks = useLoad(queries.tasks(), enabled);
  const serverOffers = offers(deployment.data, "taskList");
  const server = useLoad(
    queries.serverTaskList(serverOffers),
    enabled && deployment.data !== undefined,
  );
  const read = Boolean(inbox.data && items.data && tasks.data);
  const list: TaskList | undefined = read
    ? buildTaskList(
        {
          approvals: inbox.data?.requests ?? [],
          questions: inbox.data?.questions ?? [],
          items: items.data ?? [],
          tasks: tasks.data ?? [],
        },
        // The server's list failing to read leaves the phone's own order: the records are still all there.
        server.data ?? null,
      )
    : undefined;
  return {
    list,
    inbox,
    items,
    tasks,
    error: inbox.error || items.error || tasks.error || undefined,
    refreshes: [inbox.refresh, items.refresh, tasks.refresh, server.refresh],
  };
}
