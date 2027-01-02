import { stoppedByYouNow } from "@openbot/shared/job-end";
import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  redirectTask,
  reopenTask,
  resolveTask,
  retryTask,
  stopTask,
} from "@/lib/api/generated/tasks/tasks";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { inBackground } from "@/lib/in-background";
import { type BotTask, botTaskOf, taskKeys } from "./queries";

/** A key for one write, so a retry of it is recognised as the same write. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/**
 * A task as the server just answered it, on its own read and in the list, at once; then the lists
 * and the sidebar's badge, which its state moves too, are read again behind the screen. The write is
 * done when the server answers (`lib/in-background.ts`).
 */
function putTask(queryClient: QueryClient, task: BotTask) {
  queryClient.setQueryData(taskKeys.one(task.id), task);
  queryClient.setQueryData<BotTask[]>(taskKeys.list, (tasks) =>
    tasks?.map((one) => (one.id === task.id ? task : one)),
  );
  inBackground(
    queryClient.invalidateQueries({ queryKey: taskKeys.all }),
    queryClient.invalidateQueries({ queryKey: botLifecycleKeys.attention }),
  );
}

/** Mark a task done, or reopen one marked done. Its conversation stays either way. */
export const resolveTaskMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async ({
      id,
      done,
    }: {
      id: string;
      done: boolean;
    }): Promise<BotTask> =>
      botTaskOf(
        (
          await (done ? resolveTask : reopenTask)(
            organizationId(),
            id,
            once(),
            {
              fallback: done
                ? "Couldn't mark this task done. Try again."
                : "Couldn't reopen this task. Try again.",
            },
          )
        ).task,
      ),
    onSuccess: (task) => putTask(queryClient, task),
  });

/**
 * Try again: a task that couldn't finish runs its turn once more, in its own conversation. The server
 * keys the run on the turn count, so pressing it twice runs it once.
 */
export const tryTaskAgainMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async (id: string): Promise<BotTask> =>
      botTaskOf(
        (
          await retryTask(organizationId(), id, once(), {
            fallback: "Couldn't run this task again. Try again in a moment.",
          })
        ).task,
      ),
    onSuccess: (task) => putTask(queryClient, task),
  });

/**
 * Stop: the task's work stops as Stop in its thread stops it, and the steps it finished stay done.
 * The answer is the task as it stands once the stop landed, so its card and row read Stopped at
 * once, before the lists are read again.
 */
export const stopTaskMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async (id: string): Promise<BotTask> =>
      botTaskOf(
        (
          await stopTask(organizationId(), id, once(), {
            fallback: "Couldn't stop this task. Try again.",
          })
        ).task,
      ),
    /*
     * STOPPED HERE THE MOMENT IT IS PRESSED (`stoppedByYouNow`), as the server reads it from when the
     * Stop lands, and put back as it was if the server refuses it: TanStack Query's optimistic update
     * (tanstack.com/query/v5/docs/framework/react/guides/optimistic-updates). A read under way is let
     * go first, so it can't lay the job at work again over it.
     */
    onMutate: async (id: string) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: taskKeys.one(id), exact: true }),
        queryClient.cancelQueries({ queryKey: taskKeys.list, exact: true }),
      ]);
      const at = new Date().toISOString();
      const before = {
        one: queryClient.getQueryData<BotTask | null>(taskKeys.one(id)),
        list: queryClient.getQueryData<BotTask[]>(taskKeys.list),
      };
      queryClient.setQueryData<BotTask | null>(taskKeys.one(id), (task) =>
        task ? stoppedByYouNow(task, at) : task,
      );
      queryClient.setQueryData<BotTask[]>(taskKeys.list, (tasks) =>
        tasks?.map((one) => (one.id === id ? stoppedByYouNow(one, at) : one)),
      );
      return before;
    },
    onError: (_error, id, before) => {
      if (!before) return;
      queryClient.setQueryData(taskKeys.one(id), before.one);
      queryClient.setQueryData(taskKeys.list, before.list);
      inBackground(queryClient.invalidateQueries({ queryKey: taskKeys.all }));
    },
    onSuccess: (task) => putTask(queryClient, task),
  });

/**
 * Redirect: the person's own words to a working task, which carries on with them without being
 * stopped, once its turn under way ends (`redirectTask`). One key per press, so a retry of the same
 * press sends them once. The answer is the task as it stands, with what it was told on its card.
 */
export const redirectTaskMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async ({
      id,
      text,
      key,
    }: {
      id: string;
      text: string;
      /** The press's own key, made when it is pressed. */
      key: string;
    }): Promise<BotTask> =>
      botTaskOf(
        (
          await redirectTask(
            organizationId(),
            id,
            { text },
            { "Idempotency-Key": key },
            { fallback: "Couldn't redirect this task. Try again." },
          )
        ).task,
      ),
    onSuccess: (task) => putTask(queryClient, task),
  });
