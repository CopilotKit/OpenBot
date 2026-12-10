import { needsYouCount } from "./task-list";
import { useTaskList } from "./use-task-list";

/**
 * How many things wait on the person: the Tasks tab's Needs you (app/approvals.tsx), which is what Bots asked to
 * approve, the questions they asked, what proactivity found, and the tasks that wait on the person. The Tasks tab's
 * badge. It shares the tab's own reads (./use-task-list.ts), so the two never differ and it costs nothing of its own:
 * they are read again when the socket says what waits on the person changed, when Tasks is pulled, and when the app
 * comes back to the front. A count that fails to read keeps the last one.
 */
export function useWaitingCount(enabled: boolean): number {
  const { list } = useTaskList(enabled);
  if (!enabled || !list) return 0;
  return needsYouCount(list);
}
