import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import {
  duplicateArtifact,
  pinArtifact,
  restoreArtifactVersion,
  unpinArtifact,
} from "./api";
import { artifactKeys } from "./queries";
import type { Artifact } from "./types";

const FALLBACK = "Couldn't change this artifact. Try again in a moment.";

function invalidateArtifacts(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: artifactKeys.all });
}

/**
 * Restores an old version by copying it to the top. The newest version the person was looking at
 * goes with it, so a restore built on a stale view is refused (412) and they see the newer one.
 */
export function restoreArtifactVersionMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (variables: {
      artifactId: string;
      version: number;
      ifVersion: number;
    }): Promise<Artifact> =>
      (
        await restoreArtifactVersion(
          organizationId(),
          variables.artifactId,
          variables.version,
          { ifVersion: variables.ifVersion },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "Couldn't restore that version. Try again in a moment." },
        )
      ).artifact,
    onSettled: () => invalidateArtifacts(queryClient),
  });
}

export function duplicateArtifactMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      artifactId: string;
      version: number;
    }): Promise<Artifact> =>
      (
        await duplicateArtifact(
          organizationId(),
          variables.artifactId,
          { version: variables.version },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "Couldn't duplicate this artifact." },
        )
      ).artifact,
    onSuccess: () => invalidateArtifacts(queryClient),
  });
}

export function setArtifactPinnedMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      artifactId: string;
      pinned: boolean;
    }): Promise<void> =>
      (variables.pinned ? pinArtifact : unpinArtifact)(
        organizationId(),
        variables.artifactId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: () => invalidateArtifacts(queryClient),
  });
}
