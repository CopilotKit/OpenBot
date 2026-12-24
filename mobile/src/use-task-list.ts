import { queries } from "./queries";
import { buildTaskList, type TaskList } from "./task-list";
import { useLoad } from "./use-load";

/**
 * The Tasks tab's list and the reads it is built from, shared by the tab and its badge (./waiting-count.ts) so the two
 * always agree. Every read is one the screens already share (./queries.ts), read again when the socket says what waits
 * on the person changed, on a pull, and when the app comes back to the front. The server's merged list
 * (listTaskListEntries) orders the records the phone holds and adds what it holds no record of; an OpenBot from before
 * the list answers that it has none, and the phone orders the same records itself.
 */
export function useTaskList(enabled: boolean) {
  const inbox = useLoad(queries.approvalInbox(), enabled);
  const items = useLoad(queries.checkIns(), enabled);
  const tasks = useLoad(queries.tasks(), enabled);
  const server = useLoad(queries.serverTaskList(), enabled);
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
    server,
    error: inbox.error || items.error || tasks.error || undefined,
    refreshes: [inbox.refresh, items.refresh, tasks.refresh, server.refresh],
  };
}
