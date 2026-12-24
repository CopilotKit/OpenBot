import { useCallback, useMemo } from "react";
import { queries } from "./queries";
import { useLoad } from "./use-load";

/**
 * What a Bot is doing for the person and has done: its own activity, and the person's tasks with it. The tasks are the
 * person's whole list, shared with Needs you, so opening a Bot reads only its activity; both are read again as the
 * socket says they change.
 */
export function useBotActivity(botId: string, enabled: boolean) {
  const activity = useLoad(queries.botActivity(botId), enabled);
  const tasks = useLoad(queries.tasks(), enabled);
  const data = useMemo(
    () =>
      activity.data && tasks.data
        ? {
            activity: activity.data,
            tasks: tasks.data.filter((task) => task.botId === botId),
          }
        : undefined,
    [activity.data, tasks.data, botId],
  );
  const refreshActivity = activity.refresh;
  const refreshTasks = tasks.refresh;
  const refresh = useCallback(async () => {
    await Promise.all([refreshActivity(), refreshTasks()]);
  }, [refreshActivity, refreshTasks]);
  return {
    data,
    error: activity.error ?? tasks.error,
    pending: activity.pending || tasks.pending,
    refresh,
  };
}
