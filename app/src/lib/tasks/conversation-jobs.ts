import {
  type QueryClient,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useRef, useSyncExternalStore } from "react";
import { subscribeToQueryCache } from "@/lib/query-cache-store";
import { isTaskCard } from "./live";
import {
  type BotTask,
  taskKeys,
  taskListQueryOptions,
  taskQueryOptions,
} from "./queries";

/*
 * A CONVERSATION'S OWN JOBS, READ AS THE JOBS THEMSELVES, NOT AS ROWS OF THE WHOLE LIST.
 *
 * A job's subthread draws from its job: whether its Bot still drives there, the line the job ended
 * on, the strip saying how it ended, and whether a run of it is under way. It used to read all of
 * that out of the person's whole task list, which is read to its last page, after what a screen shows
 * (`AFTER_FIRST_CONTENT`), and held back while this tab's own writes settle. So with a long list, a
 * job's end reached its open subthread only once that whole read came round again.
 *
 * SEEN ON 1.5 (staging): a job stopped from its row, its subthread opened at once, showed no line
 * it ended on for the first seconds, and at times "{Bot} is driving" with Take over until a reload.
 *
 * Now the subthread reads each of its jobs on its own (`taskQueryOptions`, the job's own read, what
 * its row reads too), kept current by the server's words (`lib/tasks/live.ts`: a word that some job
 * moved reads the jobs on screen again). Which jobs are its own comes from the list and from every
 * job already read alone here (the row that handed it out, a Stop's answer), so a job handed out
 * after the list was last read is its own at once. The way a chat app keeps an open conversation's
 * own items current from their own reads and pushed updates, and leaves the long list to catch up.
 */

/** Whose jobs: a conversation's, or its thread's (what a turn's line knows it by). */
export type JobsOf = { channelId: string } | { threadId: string };

function isOf(task: BotTask, where: JobsOf): boolean {
  return "channelId" in where
    ? task.channelId === where.channelId
    : task.threadId === where.threadId;
}

/** The ids of the jobs already read alone (a card) whose conversation this is, in order. */
function cardIds(queryClient: QueryClient, where: JobsOf): string {
  const ids: string[] = [];
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: taskKeys.ones })) {
    if (!isTaskCard(query)) continue;
    const task = query.state.data as BotTask | null | undefined;
    if (task && isOf(task, where)) ids.push(task.id);
  }
  return ids.sort().join("\u0001");
}

/**
 * Every job of a conversation, each as its own read holds it (or the list, until that read lands).
 * `undefined` until either has answered.
 */
export function useConversationJobs(
  where: JobsOf,
  enabled: boolean,
): BotTask[] | undefined {
  const queryClient = useQueryClient();
  const listed = useQuery({
    ...taskListQueryOptions(),
    enabled,
    select: (tasks) => tasks.filter((task) => isOf(task, where)),
  }).data;
  const subscribe = useCallback(
    (changed: () => void) => subscribeToQueryCache(queryClient, changed),
    [queryClient],
  );
  const cached = useSyncExternalStore(
    subscribe,
    () => (enabled ? cardIds(queryClient, where) : ""),
    () => "",
  );
  const ids = [
    ...new Set([
      ...(listed ?? []).map((task) => task.id),
      ...(cached ? cached.split("\u0001") : []),
    ]),
  ].sort();
  const cards = useQueries({
    queries: ids.map((id) => ({ ...taskQueryOptions(id), enabled })),
  });
  const kept = useRef<BotTask[] | undefined>(undefined);
  if (listed === undefined && ids.length === 0) return undefined;
  const jobs: BotTask[] = [];
  ids.forEach((id, index) => {
    const card = cards[index]?.data;
    // A job this OpenBot has no such job for any more is none of the conversation's.
    if (card === null) return;
    const job = card ?? listed?.find((task) => task.id === id);
    if (job && isOf(job, where)) jobs.push(job);
  });
  // The same jobs, the same answer: what draws from it isn't drawn again for nothing.
  const before = kept.current;
  if (
    before &&
    before.length === jobs.length &&
    before.every((job, index) => job === jobs[index])
  )
    return before;
  kept.current = jobs;
  return jobs;
}
