import { queryOptions } from "@tanstack/react-query";
import { getArtifactSharing } from "@/lib/api/generated/artifact-sharing/artifact-sharing";
import type { ArtifactSharing } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

export type {
  ArtifactAccessRequest,
  ArtifactGrantRole,
  ArtifactInvite,
  ArtifactPersonGrant,
  ArtifactSharing,
  ArtifactTeamGrant,
  ArtifactVisibilityChoice,
} from "@/lib/api/generated/model";

export const artifactSharingKeys = {
  all: ["artifact-sharing"] as const,
  detail: (artifactId: string) =>
    ["artifact-sharing", "detail", artifactId] as const,
};

/**
 * Who can open an artifact: its audience, the people and teams it is shared with, the outside
 * people invited, the requests for access, what the organization allows, and the person's own
 * access with what they may change. Also where its link is.
 */
export function artifactSharingQueryOptions(artifactId: string) {
  return queryOptions({
    queryKey: artifactSharingKeys.detail(artifactId),
    queryFn: ({ signal }): Promise<ArtifactSharing> =>
      getArtifactSharing(organizationId(), artifactId, {
        signal,
        fallback: "Couldn't load who this is shared with.",
      }),
  });
}

/**
 * What the policy says about one of its switches. A value this app doesn't know is read as off, as
 * the API asks.
 */
export function policyAllows(value: string): boolean {
  return value === "allowed";
}
