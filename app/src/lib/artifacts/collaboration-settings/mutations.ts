import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import type { UpdateArtifactCollaborationSettingRequest } from "@/lib/api/generated/model";
import { updateArtifactCollaborationSetting } from "@/lib/api/generated/organization-settings/organization-settings";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { type CollaborationSetting, collaborationSettingKeys } from "./queries";

export type CollaborationSettingInput =
  UpdateArtifactCollaborationSettingRequest;

/** Turn presence, or connected apps in pages, on or off for the organization. An admin's. */
export function updateCollaborationSettingMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (
      change: CollaborationSettingInput,
    ): Promise<CollaborationSetting> =>
      updateArtifactCollaborationSetting(
        organizationId(),
        change,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't save the artifact settings. Try again." },
      ),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: collaborationSettingKeys.all,
      }),
  });
}
