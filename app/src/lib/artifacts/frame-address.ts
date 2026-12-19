import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  type ArtifactVersionContent,
  artifactFrameAddressQueryOptions,
  artifactKeys,
} from "./queries";

/**
 * The address a frame loads a page version at: one that is good now, kept for as long as the frame is.
 *
 * The address carries a content ticket that runs out after a few minutes, while the version read it
 * came with is kept for good (a version never changes). A frame that loaded the address from that
 * read long after it was made, such as a chat card's version opened in the side panel ten minutes
 * later, got the artifacts host's "Not found" for a private page: the expired ticket named nobody.
 * So a frame never takes the address from the version read. It takes it from
 * `artifactFrameAddressQueryOptions`, which starts from that read while it is recent, so the usual
 * open costs no second read, and reads again once it is not.
 *
 * `undefined` while a good address is on its way, `null` where there is none (no artifacts host, or
 * the read was refused), and then the address, which stays the frame's own: a read again later (a
 * new ticket) would only load the page again.
 */
export function useFrameAddress(
  artifactId: string,
  version: number,
): string | null | undefined {
  const queryClient = useQueryClient();
  const options = artifactFrameAddressQueryOptions(artifactId, version);
  // The version as it was already read, for this version or as the current one, and when.
  const seed = [
    queryClient.getQueryState<ArtifactVersionContent>(
      artifactKeys.version(artifactId, version),
    ),
    queryClient.getQueryState<ArtifactVersionContent>(
      artifactKeys.current(artifactId),
    ),
  ]
    .filter((state) => state?.data?.version.number === version)
    .sort((a, b) => (b?.dataUpdatedAt ?? 0) - (a?.dataUpdatedAt ?? 0))[0];
  const read = useQuery({
    ...options,
    ...(seed?.data
      ? {
          initialData: seed.data.contentUrl ?? null,
          initialDataUpdatedAt: seed.dataUpdatedAt,
        }
      : {}),
  });
  const [kept, setKept] = useState<string | null | undefined>(undefined);
  const good = read.isError
    ? null
    : read.data !== undefined && !read.isStale
      ? read.data
      : undefined;
  if (kept === undefined && good !== undefined) {
    setKept(good);
    return good;
  }
  return kept;
}
