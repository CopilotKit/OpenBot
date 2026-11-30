import { IconPlug, IconUsers } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { updateCollaborationSettingMutationOptions } from "@/lib/artifacts/collaboration-settings/mutations";
import { collaborationSettingQueryOptions } from "@/lib/artifacts/collaboration-settings/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/**
 * Admin, Artifacts: the organization's two switches for working together on artifacts. Presence
 * (who else has one open) and connected apps in pages. Both on by default, as OpenBot's people side
 * is open; each takes effect when switched, and is recorded in Activity.
 */
export function ArtifactCollaborationSection() {
  const setting = useQuery(collaborationSettingQueryOptions());
  const update = useMutation(
    updateCollaborationSettingMutationOptions(queryClient),
  );
  if (setting.isPending) return null;
  if (setting.error)
    return (
      <p className="text-destructive text-sm" role="alert">
        {loadFailure(
          setting.error,
          "Couldn't load the artifact settings. Try again in a moment.",
        )}
      </p>
    );
  const { presence, appsInPages } = setting.data;
  const saving = update.isPending;
  return (
    <>
      {update.error ? (
        <p className="text-destructive text-sm" role="alert">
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
              {presence
                ? "People see the pictures of everyone else who has the same artifact open."
                : "Off. Nobody sees who else has an artifact open."}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label="Show who has an artifact open"
              checked={presence}
              disabled={saving}
              onCheckedChange={(checked) =>
                update.mutate({ presence: checked })
              }
            />
          </ItemActions>
        </Item>
        <Separator />
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconPlug />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>Connected apps in pages</ItemTitle>
            <ItemDescription className="line-clamp-none">
              {appsInPages
                ? "A page artifact may use a viewer's connected apps, once they allow it. Your rules and approvals still apply."
                : "Off. Pages can't use anybody's connected apps."}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label="Connected apps in pages"
              checked={appsInPages}
              disabled={saving}
              onCheckedChange={(checked) =>
                update.mutate({ appsInPages: checked })
              }
            />
          </ItemActions>
        </Item>
      </PageRows>
    </>
  );
}
