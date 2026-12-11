import type { QueryClient } from "@tanstack/react-query";
import type { Artifact } from "@/lib/api/generated/model";
import { artifactKeys } from "./queries";

/**
 * A new version of an artifact landed, as a Bot's tool answer drawn in the conversation names it
 * (a card for a version newer than the one on screen). The record, its version list, its current
 * content and every list it is in are read again, so an open viewer steps on to the new version
 * and the Artifacts page moves it to the top. A version's own content is never read again: it
 * can't change.
 *
 * Does nothing for a version the app already has, so the cards drawn again on a reload don't read
 * everything again.
 */
export function noteArtifactVersion(
  queryClient: QueryClient,
  event: { artifactId: string; version: number },
): void {
  const known = queryClient.getQueryData<Artifact>(
    artifactKeys.detail(event.artifactId),
  );
  if (!known || known.currentVersion >= event.version) return;
  void queryClient.invalidateQueries({
    queryKey: artifactKeys.detail(event.artifactId),
  });
  void queryClient.invalidateQueries({
    queryKey: artifactKeys.versions(event.artifactId),
  });
  void queryClient.invalidateQueries({
    queryKey: artifactKeys.current(event.artifactId),
  });
  void queryClient.invalidateQueries({ queryKey: artifactKeys.lists() });
}

/**
 * An artifact was renamed, as a Bot's rename drawn in the conversation names it. Its record and every
 * list it is in are read again, so an open viewer, the artifact's other cards and the Artifacts page
 * show the new name at once. (Viewers elsewhere hear it on the artifact's socket.)
 *
 * Does nothing when the app already has that name, or has never read the artifact, so the cards
 * drawn again on a reload don't read everything again.
 */
export function noteArtifactRenamed(
  queryClient: QueryClient,
  event: { artifactId: string; title: string },
): void {
  const known = queryClient.getQueryData<Artifact>(
    artifactKeys.detail(event.artifactId),
  );
  if (!known || known.title === event.title) return;
  void queryClient.invalidateQueries({
    queryKey: artifactKeys.detail(event.artifactId),
  });
  void queryClient.invalidateQueries({ queryKey: artifactKeys.lists() });
}

/**
 * An artifact was pinned or unpinned for the person, as a Bot's pin drawn in the conversation names
 * it. Its record and every list it is in are read again, so an open viewer's Pin and Unpin and the
 * Artifacts page's Pinned list match at once.
 *
 * Does nothing when the app already shows it that way, or has never read the artifact, so the cards
 * drawn again on a reload don't read everything again.
 */
export function noteArtifactPinned(
  queryClient: QueryClient,
  event: { artifactId: string; pinned: boolean },
): void {
  const known = queryClient.getQueryData<Artifact>(
    artifactKeys.detail(event.artifactId),
  );
  if (!known || known.pinned === event.pinned) return;
  void queryClient.invalidateQueries({
    queryKey: artifactKeys.detail(event.artifactId),
  });
  void queryClient.invalidateQueries({ queryKey: artifactKeys.lists() });
}

/**
 * How often an open viewer asks whether a newer version landed. The artifact's socket says when
 * who may see it changes, not when it is saved, so a save by a Bot in another conversation, or by
 * a person elsewhere, is found by asking.
 */
export const VIEWER_REFRESH_MS = 10_000;
