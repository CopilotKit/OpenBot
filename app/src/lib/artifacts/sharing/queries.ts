import { queryOptions } from "@tanstack/react-query";
import {
  getArtifactPolicy,
  getArtifactSharing,
} from "@/lib/api/generated/artifact-sharing/artifact-sharing";
import type {
  ArtifactPolicy as ApiArtifactPolicy,
  ArtifactSharing as ApiArtifactSharing,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

/**
 * Who can see and edit one artifact: the API's `ArtifactSharing`. `access` is the server's verdict
 * on what the person asking may do (`canShare`, `canChangeVisibility`, …); the Share dialog draws
 * these and works none of them out. The open enums in it are read through `known.ts`.
 */
export type ArtifactSharing = ApiArtifactSharing;

/**
 * What the organization allows its members to do with artifacts: the API's `ArtifactPolicy`.
 * `publicLinksAvailable` false is an OpenBot with no public address (OpenBot Desktop), where
 * `publicLinks` changes nothing.
 */
export type ArtifactPolicy = ApiArtifactPolicy;

/**
 * Rooted at `artifacts`, the entity every artifact read shares, so a write anywhere in an
 * artifact's sharing reads the artifact again too: who it is open to shows on the artifact itself.
 *
 * AN ARTIFACT NAMES ITS OWN ORGANIZATION. An artifact is opened from its link, which may be in an
 * organization other than the one the person is working in (or, on the artifacts address, in none
 * the app has picked), so its sharing is asked of the organization the artifact belongs to, and
 * that organization is in the key.
 */
export const artifactSharingKeys = {
  all: ["artifacts"] as const,
  sharing: (organization: string, artifactId: string) =>
    ["artifacts", "sharing", organization, artifactId] as const,
  policy: () => ["artifacts", "policy"] as const,
};

const SHARING_FALLBACK =
  "Couldn't load who can see this artifact. Try again in a moment.";
const POLICY_FALLBACK =
  "Couldn't load the artifact settings. Try again in a moment.";

/** One artifact's sharing, from the organization it belongs to. */
export function artifactSharingQueryOptions(
  organization: string,
  artifactId: string,
) {
  return queryOptions({
    queryKey: artifactSharingKeys.sharing(organization, artifactId),
    queryFn: ({ signal }): Promise<ArtifactSharing> =>
      getArtifactSharing(organization, artifactId, {
        signal,
        fallback: SHARING_FALLBACK,
      }),
  });
}

/** The artifact policy of the organization the person is working in. Admins only. */
export function artifactPolicyQueryOptions() {
  return queryOptions({
    queryKey: artifactSharingKeys.policy(),
    queryFn: ({ signal }): Promise<ArtifactPolicy> =>
      getArtifactPolicy(organizationId(), {
        signal,
        fallback: POLICY_FALLBACK,
      }),
  });
}
