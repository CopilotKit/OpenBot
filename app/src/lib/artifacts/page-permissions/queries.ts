import type { PageCapability } from "@openbot/shared/artifacts/page-protocol";
import { queryOptions } from "@tanstack/react-query";
import { getArtifactPagePermissions } from "@/lib/api/generated/artifact-pages/artifact-pages";
import type {
  ArtifactPageCapabilityState,
  ArtifactPagePermissions,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

/**
 * What a page artifact may use for the person viewing it (api/openapi/artifact-pages.yaml): each
 * capability, whether it is available here at all, and what the person answered the first time the
 * page asked (null until they do). The server holds the answer, so it follows them to every device,
 * and refuses a page's call without it.
 */

export type PagePermissions = ArtifactPagePermissions;
export type PageCapabilityState = ArtifactPageCapabilityState;

export const pagePermissionKeys = {
  all: ["artifact-page-permissions"] as const,
  artifact: (artifactId: string) =>
    ["artifact-page-permissions", artifactId] as const,
};

export function pagePermissionsQueryOptions(artifactId: string) {
  return queryOptions({
    queryKey: pagePermissionKeys.artifact(artifactId),
    queryFn: ({ signal }): Promise<PagePermissions> =>
      getArtifactPagePermissions(organizationId(), artifactId, {
        signal,
        fallback: "Couldn't load what this page may use.",
      }),
  });
}

/** One capability's state from the answer. */
export function capabilityState(
  permissions: PagePermissions,
  capability: PageCapability,
): PageCapabilityState {
  return permissions[capability];
}
