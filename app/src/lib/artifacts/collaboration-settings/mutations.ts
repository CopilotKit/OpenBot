import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import type { UpdateArtifactCollaborationSettingRequest } from "@/lib/api/generated/model";
import { updateArtifactCollaborationSetting } from "@/lib/api/generated/organization-settings/organization-settings";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { drawAnswer, optimistically } from "@/lib/optimistic";
import { type CollaborationSetting, collaborationSettingKeys } from "./queries";

export type CollaborationSettingInput =
  UpdateArtifactCollaborationSettingRequest;

/**
 * Turn presence, or connected apps in pages, on or off for the organization. An admin's.
 *
 * The switch moves in the frame it is pressed in (`optimistically`), and goes back with the server's
 * reason when it refuses. The server's answer is the setting as saved, which replaces the guess.
 */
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
    ...optimistically<CollaborationSettingInput, CollaborationSetting>(
      queryClient,
      {
        mutationKey: [...collaborationSettingKeys.all, "write"],
        queryKey: collaborationSettingKeys.all,
        apply: (setting, change) => ({ ...setting, ...change }),
      },
    ),
    onSuccess: (saved, _change, kept) =>
      drawAnswer(queryClient, collaborationSettingKeys.all, saved, kept),
  });
}
