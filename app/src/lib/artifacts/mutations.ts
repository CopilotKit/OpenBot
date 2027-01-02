import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  deleteArtifact,
  duplicateArtifact,
  restoreArtifactVersion,
  updateArtifact,
} from "@/lib/api/generated/artifacts/artifacts";
import type {
  Artifact,
  ArtifactSummary,
  ArtifactVersion,
  ArtifactWriteResult,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { inEveryList, optimisticallyAcross } from "@/lib/optimistic-lists";
import { artifactKeys } from "./queries";

const FALLBACK = "Couldn't change this artifact. Try again in a moment.";

/** Every read of artifacts again, behind the screen: the write is done when the server answers. */
function refreshArtifacts(queryClient: QueryClient) {
  inBackground(queryClient.invalidateQueries({ queryKey: artifactKeys.all }));
}

/**
 * An artifact and the version a write just made, as the server answered them: its record, and the
 * version at the top of its history, so the viewer that asked draws the new version at once.
 */
function putWritten(queryClient: QueryClient, written: ArtifactWriteResult) {
  const id = written.artifact.id;
  queryClient.setQueryData<Artifact>(artifactKeys.detail(id), written.artifact);
  queryClient.setQueryData<ArtifactVersion[]>(
    artifactKeys.versions(id),
    (versions) =>
      versions && [
        written.version,
        ...versions.filter((one) => one.number !== written.version.number),
      ],
  );
}

/** A version's number as the ETag a write names in If-Match: `"3"`. */
export function versionTag(version: number): string {
  return `"${version}"`;
}

/**
 * Restores an earlier version by copying it to the top as a new one: nothing in the history is lost.
 * The restore names the version the person was looking at as current (If-Match), so one built on a
 * stale view is refused (412) and they see the newer version first. Read again either way, behind
 * the screen.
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
    onSuccess: (written) => putWritten(queryClient, written),
    onSettled: () => refreshArtifacts(queryClient),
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
    // The copy opens on its own record at once.
    onSuccess: (written) => {
      putWritten(queryClient, written);
      refreshArtifacts(queryClient);
    },
  });
}

/**
 * Deletes an artifact for good: every version, its comments and what its page kept. Only its owner
 * may (the record's `canDelete`). Off the lists once the server has deleted it, and the lists read
 * again behind the screen; the screen that deleted it leaves, then drops its reads with
 * `forgetArtifact`.
 */
export function deleteArtifactMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: { artifactId: string }): Promise<void> =>
      deleteArtifact(
        organizationId(),
        variables.artifactId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't delete this artifact. Try again in a moment." },
      ),
    onSuccess: (_done, { artifactId }) => {
      inEveryList<ArtifactSummary>(
        queryClient,
        artifactKeys.lists(),
        "artifacts",
        (artifacts) => artifacts.filter((one) => one.id !== artifactId),
      );
      inBackground(
        queryClient.invalidateQueries({ queryKey: artifactKeys.lists() }),
      );
    },
  });
}

/** Drops a deleted artifact's own reads: nothing reads them again, since it is gone. */
export function forgetArtifact(queryClient: QueryClient, artifactId: string) {
  for (const key of [
    artifactKeys.detail(artifactId),
    artifactKeys.current(artifactId),
    artifactKeys.versions(artifactId),
  ])
    queryClient.removeQueries({ queryKey: key });
}

/**
 * Renames an artifact. It needs the right to edit it (the record's `canEdit`), makes no new version,
 * and its open viewers are told on its events socket. The record the server answers takes the old
 * one's place at once; the lists read again behind the screen.
 */
export function renameArtifactMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      artifactId: string;
      title: string;
    }): Promise<Artifact> =>
      (
        await updateArtifact(
          organizationId(),
          variables.artifactId,
          { title: variables.title },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "Couldn't rename this artifact. Try again in a moment." },
        )
      ).artifact,
    onSuccess: (artifact) => {
      queryClient.setQueryData<Artifact>(
        artifactKeys.detail(artifact.id),
        artifact,
      );
      refreshArtifacts(queryClient);
    },
  });
}

/** The pin writes, so the refetch after them waits for the last. */
export const setArtifactPinnedMutationKey = [
  ...artifactKeys.all,
  "pin",
] as const;

type PinChange = { artifactId: string; pinned: boolean };

/**
 * Pins an artifact for the person, or unpins it. Pinned ones have a list of their own. Pin says
 * Unpin (and the other way) from the frame it is pressed in, and a refusal puts it back; the lists
 * are read again behind the screen.
 */
export function setArtifactPinnedMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: PinChange): Promise<void> => {
      await updateArtifact(
        organizationId(),
        variables.artifactId,
        { pinned: variables.pinned },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      );
    },
    ...optimisticallyAcross<PinChange>(queryClient, {
      mutationKey: setArtifactPinnedMutationKey,
      queryKey: ({ artifactId }) => artifactKeys.detail(artifactId),
      apply: (artifact, { pinned }) => ({
        ...(artifact as Artifact),
        pinned,
      }),
      refresh: () => [artifactKeys.all],
    }),
  });
}
