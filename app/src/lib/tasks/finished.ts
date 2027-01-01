import type { QueryClient } from "@tanstack/react-query";
import { artifactKeys } from "@/lib/artifacts/queries";
import { conversationFilesKey } from "@/lib/channels/conversation-files";
import { type BotTask, taskKeys } from "./queries";

/**
 * A TASK'S TURN ENDED: EVERYTHING IT BRINGS IS READ AGAIN TOGETHER, WHEREVER IT WAS HEARD.
 *
 * A task that stops working (it finished, it needs the person, it couldn't finish) says so in the
 * conversation that asked for it, with what it made. The app hears the end in several places: a
 * task's row reads the task every few seconds while it works, the socket says the asking
 * conversation's work changed, the server hints that what waits on the person moved. Each of those
 * refreshed only its own read. The row turned Done live, but the result and the artifact card under
 * it came in only through a second, separate signal (the asking conversation's row in the list
 * saying the Bot spoke), and where that was missed or read too early the chat that asked showed
 * Done with nothing under it until it was opened again (FOUND IN THE END-TO-END RUN on staging,
 * 1.5 candidate 258: "a task's artifact card appears in the main chat only after a reopen").
 *
 * So the end is heard once, here, from the task's own read, whichever of those read it, and every
 * piece of the result is read again with it:
 * - the task thread's Files and links, where the result's artifact cards come from (`MadeByTask`);
 * - the artifact lists, which list what it made;
 * - the conversation that asked, told to read its history until the task's report is in it
 *   (`onTaskEnded`, taken by the chat open on it).
 *
 * Only an end this tab saw happen: a task first read already finished is what its page opened with,
 * and its report is already in the history that page read.
 */

/** A task is under way; any other status is an end its report is said for. */
function working(task: BotTask | null | undefined): boolean {
  return task?.status === "working";
}

const listeners = new Map<string, Set<(taskId: string) => void>>();

/** Hear the ends of the tasks asked for in this conversation, by task id. */
export function onTaskEnded(
  channelId: string,
  listener: (taskId: string) => void,
): () => void {
  let forChannel = listeners.get(channelId);
  if (!forChannel) {
    forChannel = new Set();
    listeners.set(channelId, forChannel);
  }
  const heard = forChannel;
  heard.add(listener);
  return () => {
    heard.delete(listener);
    if (heard.size === 0) listeners.delete(channelId);
  };
}

/** Everything a task's end brings, read again now. */
export function taskEnded(queryClient: QueryClient, task: BotTask): void {
  void queryClient.invalidateQueries({
    queryKey: conversationFilesKey(task.channelId),
  });
  void queryClient.invalidateQueries({ queryKey: artifactKeys.lists() });
  if (!task.originChannelId) return;
  for (const listener of [...(listeners.get(task.originChannelId) ?? [])])
    listener(task.id);
}

/**
 * Watch every task this tab reads alone, and call `taskEnded` for each one seen working that is then
 * read as no longer working. Returns how to stop.
 */
export function watchTaskEnds(queryClient: QueryClient): () => void {
  /** Each task's last status seen, by id. */
  const seen = new Map<string, string>();
  const look = (task: BotTask) => {
    const before = seen.get(task.id);
    seen.set(task.id, task.status);
    if (before === "working" && !working(task)) taskEnded(queryClient, task);
  };
  // What is held already is where things stand, not an end seen.
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: taskKeys.ones })) {
    const task = taskIn(query.state.data);
    if (task) seen.set(task.id, task.status);
  }
  return queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    if (!isOneTask(event.query.queryKey)) return;
    const task = taskIn(event.query.state.data);
    if (task) look(task);
  });
}

/**
 * A task read alone (`taskQueryOptions`): what every row and card of a task reads, kept live while
 * it works and read again on every word that it moved. The one read per task, so its states come in
 * order; the list, read at other moments, could say Working after it had said Done.
 */
function isOneTask(queryKey: readonly unknown[]): boolean {
  return (
    queryKey.length === taskKeys.ones.length + 1 &&
    taskKeys.ones.every((part, at) => queryKey[at] === part)
  );
}

function taskIn(data: unknown): BotTask | null {
  return data && typeof data === "object" && "status" in data
    ? (data as BotTask)
    : null;
}
