import { useMutation, useQuery } from "@tanstack/react-query";
import { IconUsers } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { updateCollaborationSettingMutationOptions } from "@/lib/artifacts/collaboration-settings/mutations";
import { collaborationSettingQueryOptions } from "@/lib/artifacts/collaboration-settings/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/**
 * Admin, Artifacts: Working together. Whether people see who else has an artifact open (presence).
 * On by default, as OpenBot's people side is open; it takes effect when switched, and is recorded in
 * Activity. Connected apps in pages is the policy's own row in Sharing, beside it.
 */
export function ArtifactCollaborationSection() {
  const setting = useQuery(collaborationSettingQueryOptions());
  const update = useMutation(
    updateCollaborationSettingMutationOptions(queryClient),
  );
  return (
    <PageSection title="Working together">
      {setting.isPending ? null : setting.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            setting.error,
            "Couldn't load the artifact settings. Try again in a moment.",
          )}
        </p>
      ) : (
        <>
          {update.error ? (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {failureSaid(update.error)}
            </p>
          ) : null}
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconUsers />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Show who has an artifact open</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {setting.data.presence
                    ? "People see the pictures of everyone else who has the same artifact open."
                    : "Off. Nobody sees who else has an artifact open."}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label="Show who has an artifact open"
                  checked={setting.data.presence}
                  disabled={update.isPending}
                  onCheckedChange={(checked) =>
                    update.mutate({ presence: checked })
                  }
                />
              </ItemActions>
            </Item>
          </PageRows>
        </>
      )}
    </PageSection>
  );
}
