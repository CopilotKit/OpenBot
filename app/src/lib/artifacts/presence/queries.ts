import { queryOptions } from "@tanstack/react-query";
import { listArtifactViewers } from "@/lib/api/generated/artifact-presence/artifact-presence";
import type { ArtifactViewer } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

/**
 * Who has an artifact open right now (api/openapi/artifact-comments.yaml, Artifact presence). The
 * viewer says it has the artifact open itself (`joinPresence` in ./mutations.ts), and the socket's
 * artifactActivity keeps the list current between reads.
 */

export type Viewer = ArtifactViewer;

export const presenceKeys = {
  all: ["artifact-presence"] as const,
  viewers: (artifactId: string) =>
    ["artifact-presence", artifactId, "viewers"] as const,
};

/** The first page is plenty: avatars past a handful are a count. */
export function viewersQueryOptions(artifactId: string) {
  return queryOptions({
    queryKey: presenceKeys.viewers(artifactId),
    queryFn: async ({ signal }): Promise<Viewer[]> =>
      (
        await listArtifactViewers(
          organizationId(),
          artifactId,
          { limit: 50 },
          { signal, fallback: "Couldn't load who has this open." },
        )
      ).viewers,
  });
}
