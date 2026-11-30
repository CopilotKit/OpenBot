import type { QueryClient } from "@tanstack/react-query";
import { artifactKeys } from "./queries";
import type { Artifact } from "./types";

/**
 * A new version of an artifact landed: from the socket's artifact event, or from a Bot's tool result
 * drawn in the conversation that names a version newer than the one on screen. The record, its
 * version list and every list it is in are read again, so an open viewer steps on to the new version
 * and the Artifacts page moves it to the top. A version's content is never read again: it can't
 * change.
 *
 * Does nothing for a version the app already has, so a card drawn again on a reload does not read
 * everything again.
 */
export function noteArtifactVersion(
  queryClient: QueryClient,
  event: { artifactId: string; version: number },
): void {
  const known = queryClient.getQueryData<Artifact>(
    artifactKeys.detail(event.artifactId),
  );
  if (known && known.latestVersion >= event.version) return;
  void queryClient.invalidateQueries({
    queryKey: artifactKeys.detail(event.artifactId),
  });
  void queryClient.invalidateQueries({
    queryKey: artifactKeys.versions(event.artifactId),
  });
  void queryClient.invalidateQueries({ queryKey: artifactKeys.lists() });
}

/**
 * The artifact can no longer be opened by this person (deleted, or their access removed): its
 * record is read again so the viewer says so, and the lists drop it.
 */
export function noteArtifactGone(
  queryClient: QueryClient,
  artifactId: string,
): void {
  void queryClient.invalidateQueries({
    queryKey: artifactKeys.detail(artifactId),
  });
  void queryClient.invalidateQueries({ queryKey: artifactKeys.lists() });
}

/** How often an open viewer asks whether a newer version landed, when no event says so first. */
export const VIEWER_REFRESH_MS = 15_000;
