import { queries } from "./queries";
import { waitingTasks } from "./tasks";
import { useLoad } from "./use-load";

/**
 * How many things Needs you lists: what the Bots' check-ins found and the tasks that wait on the
 * person. The Needs you tab's badge. It shares Needs you's own reads (./queries.ts), so the two never
 * differ and it costs nothing of its own: both are read again when the socket says what needs the
 * person changed (`needsYou`), when Needs you is pulled, and when the app comes back to the front.
 * A count that fails to read keeps the last one.
 */
export function useNeedsYouCount(enabled: boolean): number {
  const items = useLoad(queries.checkIns(), enabled);
  const tasks = useLoad(queries.tasks(), enabled);
  if (!enabled) return 0;
  return (items.data?.length ?? 0) + waitingTasks(tasks.data ?? []).length;
}
