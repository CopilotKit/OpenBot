import { jobEnded } from "@openbot/shared/job-end";
import type { Query, QueryClient } from "@tanstack/react-query";
import { readAgain } from "@/lib/channels/row-lists";
import { type BotTask, taskKeys } from "./queries";

/*
 * A TASK'S CARD STAYS CURRENT FROM WHAT THE SOCKET SAYS, READ AGAIN ONLY AT ITS OWN TURN'S EDGES.
 *
 * Every card of a task (its row under the reply that handed it out, the line under it saying what the
 * person told it, its report) reads the one task (`taskQueryOptions`). It used to be read again on
 * every word that anything moved: each turn starting and ending in the conversation that asked for
 * it, each hint that what waits on the person changed (one read per card, and one more for a read
 * under way), each work event (twice), and every three seconds while it worked, once for each part
 * that drew it.
 *
 * SEEN IN REAL USE (1 Jan 2027): three short turns with the General Assistant read its
 * conversation's tasks 42 times from one tab.
 *
 * Now, as TkDodo's "Using WebSockets with React Query" (6 Jun 2021) and TanStack Query's guides on
 * invalidation and `setQueryData` have it, a push stream keeps the cached item current and a read is
 * asked for only where the stream carries too little:
 * - a line said in the task's own conversation is a step it took: its last activity is laid on the
 *   cached task, with no read (`patchTaskSteps`);
 * - its own conversation's turn starting or ending is where its state moves: it is read again then,
 *   once, a read under way joined and followed by one more (`readAgain`), never a second alongside;
 * - a word that some task moved without naming which (a hint that what waits on the person changed,
 *   the conversation that asked saying a task reported back) reads the task list, which the app reads
 *   on that word anyway, and every card is laid from its answer (`keepCardsWithList`). Only where no
 *   screen reads the list are the cards read themselves;
 * - nothing is read on a timer while the server says these words (`taskQueryOptions`).
 */

/** The task a card's read holds, or nothing for one not read yet or not on this OpenBot. */
function taskOf(query: Query): BotTask | null {
  const data = query.state.data;
  return data && typeof data === "object" && "id" in data
    ? (data as BotTask)
    : null;
}

/** Every task read alone (`taskQueryOptions`), whichever screen drew it. */
function cards(queryClient: QueryClient): Query[] {
  return queryClient
    .getQueryCache()
    .findAll({ queryKey: taskKeys.ones })
    .filter((query) => query.queryKey.length === taskKeys.ones.length + 1);
}

/** Whether a query is a card: one task read alone (`taskQueryOptions`). */
export function isTaskCard(query: Pick<Query, "queryKey">): boolean {
  const key = query.queryKey;
  return (
    key.length === taskKeys.ones.length + 1 &&
    key[0] === taskKeys.ones[0] &&
    key[1] === taskKeys.ones[1]
  );
}

/** Whether a query is the task list, whose answer lays every card (`keepCardsWithList`). */
export function isTaskList(query: Pick<Query, "queryKey">): boolean {
  const key = query.queryKey;
  return (
    key.length === taskKeys.list.length &&
    key[0] === taskKeys.list[0] &&
    key[1] === taskKeys.list[1]
  );
}

/** The clients whose task list lays every card from its answer (`keepCardsWithList`). */
const listFollowed = new WeakSet<QueryClient>();

/** Whether a read of the task list is on screen and lays the cards: then they need no reads of their own. */
export function listFeedsCards(queryClient: QueryClient): boolean {
  if (!listFollowed.has(queryClient)) return false;
  return Boolean(
    queryClient
      .getQueryCache()
      .find({ queryKey: taskKeys.list, exact: true })
      ?.isActive(),
  );
}

/**
 * Whether a job's next change comes only as a word that some task moved: it was stopped or couldn't
 * finish, and the line it ended on isn't kept yet. The server keeps that line once the job's last run
 * has wound down, after that run's own end (`taskTurnEdge`), and says only that some task moved.
 */
function lineToCome(task: BotTask | null): boolean {
  const end = jobEnded(task);
  return (
    end !== null &&
    end !== "done" &&
    !task?.ending &&
    (task?.endings?.length ?? 0) === 0
  );
}

/**
 * Some task moved, and the word doesn't say which (`channelId` narrows it to the tasks a conversation
 * asked for, or that run in it). The task list is read on the same word, and its answer lays every
 * card; only where no screen reads it is each card read, once.
 *
 * A JOB ON SCREEN WHOSE LINE IS STILL TO COME IS READ ITSELF, NOW, whatever the list does
 * (`lineToCome`): its row, and its subthread's line and strip. Every other move of a job on screen
 * comes at its own turn's edges (`taskTurnEdge`). The list is read to its last page, after what a
 * screen shows, and held back while this tab's writes settle (a Stop is one), so laying that line
 * from it kept it from the job's open subthread for seconds, and longer on a long list
 * (`useConversationJobs`). SEEN ON 1.5 (staging). One read per such job, joined with one under way.
 */
export function tasksMayHaveMoved(
  queryClient: QueryClient,
  channelId?: string,
): void {
  const fed = listFeedsCards(queryClient);
  for (const query of cards(queryClient)) {
    // A task this OpenBot has no such task for (`taskQueryOptions`) is never asked about again.
    if (query.state.data === null) continue;
    if (fed && !(query.isActive() && lineToCome(taskOf(query)))) continue;
    const task = taskOf(query);
    if (
      channelId !== undefined &&
      task &&
      task.originChannelId !== channelId &&
      task.channelId !== channelId
    )
      continue;
    readAgain(queryClient, query);
  }
}

/**
 * The task lists (the Bots page, the sidebar's count, the Tasks list) read again on a word that some
 * task moved; their answer lays the cards (`keepCardsWithList`). Not the cards themselves. A read
 * under way is let finish and followed by one more.
 */
export function readTaskListsAgain(queryClient: QueryClient): void {
  for (const query of queryClient.getQueryCache().findAll({
    queryKey: taskKeys.all,
    predicate: (query) => query.queryKey[1] !== taskKeys.ones[1],
  }))
    readAgain(queryClient, query);
}

/**
 * A turn started or ended in a task's own conversation: that task, and no other, is read again, once.
 * A read already under way is let finish and followed by one more, since it may predate the edge.
 */
export function taskTurnEdge(queryClient: QueryClient, channelId: string) {
  for (const query of cards(queryClient))
    if (taskOf(query)?.channelId === channelId) readAgain(queryClient, query);
}

/**
 * A line said in a task's own conversation is a step it took: its last activity moves on the cached
 * task, with no read. The read's own time is kept, so a list read begun before it still lays newer
 * state over it.
 */
export function patchTaskSteps(
  queryClient: QueryClient,
  channelId: string,
  at: string | null,
): void {
  if (!at) return;
  for (const query of cards(queryClient)) {
    const task = taskOf(query);
    if (task?.channelId !== channelId) continue;
    const held: string | undefined = task.lastActivityAt;
    if (held !== undefined && held >= at) continue;
    const stepped: BotTask = { ...task, lastActivityAt: at };
    queryClient.setQueryData<BotTask | null>(query.queryKey, stepped, {
      updatedAt: query.state.dataUpdatedAt,
    });
  }
}

/**
 * Lay every card from the task list's answer: each task the list holds, on each card last read before
 * that list read began. A card read since keeps its own, newer answer. Returns how to stop.
 */
export function keepCardsWithList(queryClient: QueryClient): () => void {
  listFollowed.add(queryClient);
  const cache = queryClient.getQueryCache();
  /** When the list's read under way began. */
  let listAskedAt = 0;
  const unsubscribe = cache.subscribe((event) => {
    if (event.type !== "updated") return;
    const key = event.query.queryKey;
    if (key.length !== taskKeys.list.length || key[1] !== taskKeys.list[1])
      return;
    if (key[0] !== taskKeys.list[0]) return;
    if (event.action.type === "fetch") {
      listAskedAt = Date.now();
      return;
    }
    if (event.action.type !== "success" || event.action.manual) return;
    const listed = event.query.state.data as BotTask[] | undefined;
    if (!Array.isArray(listed)) return;
    const byId = new Map(listed.map((task) => [task.id, task]));
    for (const query of cards(queryClient)) {
      const held = taskOf(query);
      const fresh = held ? byId.get(held.id) : undefined;
      if (!held || !fresh) continue;
      if (query.state.dataUpdatedAt >= listAskedAt) continue;
      if (JSON.stringify(held) === JSON.stringify(fresh)) continue;
      queryClient.setQueryData<BotTask | null>(query.queryKey, fresh, {
        updatedAt: listAskedAt,
      });
    }
  });
  return () => {
    unsubscribe();
    listFollowed.delete(queryClient);
  };
}
