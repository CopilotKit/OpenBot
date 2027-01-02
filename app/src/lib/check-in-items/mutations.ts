import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { markCheckInItemOpened } from "@/lib/api/generated/check-ins/check-ins";
import type { CheckInItem } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { checkInItemKeys } from "./queries";

/**
 * THE PERSON OPENED A FINDING'S PAGE (markCheckInItemOpened). The server keeps the first opening,
 * so a second tab, a reload or a retry answers the same moment. The item is answered with its
 * `openedAt`, put straight into the item's read, and the Bot's Findings list reads again, where the
 * finding now says Opened. Nothing else changes: opening never starts work.
 */
export function markCheckInItemOpenedMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: ["check-in-items", "opened"],
    mutationFn: async (id: string): Promise<CheckInItem> =>
      (
        await markCheckInItemOpened(
          organizationId(),
          id,
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "Couldn't note that this was opened." },
        )
      ).checkInItem,
    onSuccess: (item) => {
      queryClient.setQueryData(checkInItemKeys.detail(item.id), item);
      inBackground(
        queryClient.invalidateQueries({
          queryKey: checkInItemKeys.bot(item.botId),
        }),
      );
    },
  });
}
