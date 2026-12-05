import { useInfiniteQuery } from "@tanstack/react-query";
import { deleteRoutineMutationKey } from "@/lib/routines/mutations";
import { routineRunsQueryOptions } from "@/lib/routines/queries";
import { useDeletedHere } from "./routine-detail-missing";

/**
 * A routine's runs, newest first, a page at a time (`data` is every run read so far, and
 * `fetchNextPage` reads the next page), read until the routine is deleted from this browser.
 *
 * The screen stays up for a moment after a delete, and a read in that moment asks for the runs of a
 * routine that is gone and is answered 404. So from the moment a delete of this routine is on its
 * way, its runs are not read: the delete drops what was read (`deleteRoutineMutationOptions`), and
 * nothing here asks again.
 */
export function useRoutineRuns(routineId: string) {
  const deleted = useDeletedHere<string>(
    deleteRoutineMutationKey,
    (id) => id === routineId,
  );
  return useInfiniteQuery({
    ...routineRunsQueryOptions(routineId),
    enabled: !deleted,
  });
}
