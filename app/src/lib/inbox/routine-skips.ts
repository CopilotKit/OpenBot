import { useQuery } from "@tanstack/react-query";
import type { TaskListEntry } from "@/lib/api/generated/model";
import {
  type RoutineRecord,
  routinesQueryOptions,
} from "@/lib/routines/queries";

/*
 * A ROUTINE'S RUN THAT WAITS ON THE PERSON SAYS ON INBOX HOW MANY OF ITS TIMES IT HAS SKIPPED, as its
 * row on Routines does ("2 runs skipped"), read from the same `waiting` on the routine
 * (api/openapi/schedules.yaml). A routine skips its times while its run waits (cron's overlap rule),
 * so the question on Inbox is also what holds the routine up, and says so.
 *
 * The run's question or approval is the entry still waiting in the conversation the wait names,
 * raised once the run began. A server that predates `waiting`, or a routine list that can't be read,
 * says nothing: the row reads as any other.
 */

type Waiting = Pick<TaskListEntry, "state" | "conversationId" | "raisedAt">;

/** How many of a waiting routine's times were skipped while this entry waited; 0 for any other. */
export function routineSkips(
  entry: Waiting,
  routines: readonly RoutineRecord[],
): number {
  if (entry.state !== "needs_you" || !entry.conversationId) return 0;
  const raised = Date.parse(entry.raisedAt);
  const wait = routines.find(
    ({ waiting }) =>
      waiting?.conversationId === entry.conversationId &&
      raised >= Date.parse(waiting.since),
  )?.waiting;
  return wait?.skippedRuns ?? 0;
}

/** The entry's routine's skipped times, from the person's routines as Routines reads them. */
export function useRoutineSkips(entry: Waiting): number {
  const { data } = useQuery({
    ...routinesQueryOptions(),
    enabled: entry.state === "needs_you" && entry.conversationId !== null,
    select: (page) => routineSkips(entry, page.routines),
  });
  return data ?? 0;
}
