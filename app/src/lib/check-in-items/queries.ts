import { queryOptions } from "@tanstack/react-query";
import { getCheckInItem } from "@/lib/api/generated/check-ins/check-ins";
import type { CheckInItem } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { hinted } from "@/lib/live/hinted";

/**
 * One item a Bot raised, open or not, read by its id: for a card that shows an item where it was
 * raised (a suggestion in a conversation) and keeps showing what became of it after a reload. Its
 * `status` is `open`, `started`, `dismissed` (hidden), `superseded` (cleared) or, from a newer server,
 * a status this app doesn't know yet.
 */
export type CheckInItemRecord = CheckInItem;

export const checkInItemKeys = {
  all: ["check-in-items"] as const,
  detail: (id: string) => ["check-in-items", "detail", id] as const,
};

/**
 * Read again on the same word the suggestions list is (`needsYou`): an item started, hidden or
 * cleared anywhere moves on here too.
 */
export const checkInItemQueryOptions = (id: string) =>
  queryOptions({
    queryKey: checkInItemKeys.detail(id),
    queryFn: async ({ signal }): Promise<CheckInItemRecord> =>
      (
        await getCheckInItem(organizationId(), id, {
          signal,
          fallback: "Couldn't load this suggestion.",
        })
      ).checkInItem,
    ...hinted("needsYou"),
  });
