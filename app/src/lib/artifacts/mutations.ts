import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  duplicateArtifact,
  restoreArtifactVersion,
  updateArtifact,
} from "@/lib/api/generated/artifacts/artifacts";
import type { ArtifactWriteResult } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { artifactKeys } from "./queries";

const FALLBACK = "Couldn't change this artifact. Try again in a moment.";

function invalidateArtifacts(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: artifactKeys.all });
}

/** A version's number as the ETag a write names in If-Match: `"3"`. */
export function versionTag(version: number): string {
  return `"${version}"`;
}

/**
 * Restores an earlier version by copying it to the top as a new one: nothing in the history is lost.
 * The restore names the version the person was looking at as current (If-Match), so one built on a
 * stale view is refused (412) and they see the newer version first.
 */
export function restoreArtifactVersionMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (variables: {
      artifactId: string;
      version: number;
      current: number;
    }): Promise<ArtifactWriteResult> =>
      restoreArtifactVersion(
        organizationId(),
        variables.artifactId,
        variables.version,
        {
          "Idempotency-Key": idempotencyKey(),
          "If-Match": versionTag(variables.current),
        },
        {},
        { fallback: "Couldn't restore that version. Try again in a moment." },
      ),
    onSettled: () => invalidateArtifacts(queryClient),
  });
}

/** A copy of one version as a new artifact of the person's own, private to them. */
export function duplicateArtifactMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      artifactId: string;
      version: number;
    }): Promise<ArtifactWriteResult> =>
      duplicateArtifact(
        organizationId(),
        variables.artifactId,
        { "Idempotency-Key": idempotencyKey() },
        { version: variables.version },
        { fallback: "Couldn't duplicate this artifact." },
      ),
    onSuccess: () => invalidateArtifacts(queryClient),
  });
}

/** Pins an artifact for the person, or unpins it. Pinned ones have a list of their own. */
export function setArtifactPinnedMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      artifactId: string;
      pinned: boolean;
    }): Promise<void> => {
      await updateArtifact(
        organizationId(),
        variables.artifactId,
        { pinned: variables.pinned },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      );
    },
    onSuccess: () => invalidateArtifacts(queryClient),
  });
}
