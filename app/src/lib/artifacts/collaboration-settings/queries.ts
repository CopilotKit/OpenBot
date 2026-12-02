import { queryOptions } from "@tanstack/react-query";
import type { ArtifactCollaborationSetting } from "@/lib/api/generated/model";
import { getArtifactCollaborationSetting } from "@/lib/api/generated/organization-settings/organization-settings";
import { organizationId } from "@/lib/api/request";

/**
 * The admin's two switches for working together on artifacts: whether people see who else has one
 * open (`presence`), and whether page artifacts may use the viewer's connected apps
 * (`appsInPages`). Every member reads them, so a viewer knows what to offer. Both on by default.
 */

export type CollaborationSetting = ArtifactCollaborationSetting;

export const collaborationSettingKeys = {
  all: ["artifact-collaboration-setting"] as const,
};

export function collaborationSettingQueryOptions() {
  return queryOptions({
    queryKey: collaborationSettingKeys.all,
    queryFn: ({ signal }): Promise<CollaborationSetting> =>
      getArtifactCollaborationSetting(organizationId(), {
        signal,
        fallback: "Couldn't load the artifact settings.",
      }),
    staleTime: 60_000,
  });
}
