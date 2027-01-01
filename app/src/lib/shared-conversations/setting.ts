import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import type {
  SharedConversationsSetting,
  UpdateSharedConversationsSettingRequest,
} from "@/lib/api/generated/model";
import {
  getSharedConversationsSetting,
  updateSharedConversationsSetting,
} from "@/lib/api/generated/organization-settings/organization-settings";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { drawAnswer, optimistically } from "@/lib/optimistic";

/**
 * The admin's switch for shared conversations in the organization: on by default, and where it is
 * off nobody in the organization is offered them, whoever else they are offered to. Its own address,
 * as artifact collaboration has (`/settings/shared-conversations`); every member may read it.
 */
export const sharedConversationsSettingKeys = {
  all: ["shared-conversations-setting"] as const,
};

export function sharedConversationsSettingQueryOptions() {
  return queryOptions({
    queryKey: sharedConversationsSettingKeys.all,
    queryFn: ({ signal }): Promise<SharedConversationsSetting> =>
      getSharedConversationsSetting(organizationId(), {
        signal,
        fallback: "Couldn't load the shared conversations setting.",
      }),
    staleTime: 60_000,
    // A server that predates the setting, or one that doesn't offer them here, answers no: once.
    retry: false,
  });
}

/**
 * Turn shared conversations on or off for the organization. An admin's. The switch moves in the
 * frame it is pressed in and goes back with the server's reason when it refuses. Who is offered
 * them is read again after, since the switch decides it.
 */
export function updateSharedConversationsSettingMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (
      change: UpdateSharedConversationsSettingRequest,
    ): Promise<SharedConversationsSetting> =>
      updateSharedConversationsSetting(
        organizationId(),
        change,
        { "Idempotency-Key": idempotencyKey() },
        {
          fallback:
            "Couldn't save the shared conversations setting. Try again.",
        },
      ),
    ...optimistically<
      UpdateSharedConversationsSettingRequest,
      SharedConversationsSetting
    >(queryClient, {
      mutationKey: [...sharedConversationsSettingKeys.all, "write"],
      queryKey: sharedConversationsSettingKeys.all,
      apply: (setting, change) => ({ ...setting, ...change }),
    }),
    onSuccess: (saved, _change, kept) => {
      drawAnswer(queryClient, sharedConversationsSettingKeys.all, saved, kept);
      void queryClient.invalidateQueries({
        queryKey: ["deployment", "shared-conversations"],
      });
    },
  });
}
