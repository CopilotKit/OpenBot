import { useMutation, useQuery } from "@tanstack/react-query";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { useSharedConversations } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import {
  sharedConversationsSettingQueryOptions,
  updateSharedConversationsSettingMutationOptions,
} from "@/lib/shared-conversations/setting";
import { queryClient } from "@/query-client";

/**
 * Admin, People: Working together. Whether the organization's members may use shared conversations,
 * built as artifact collaboration's row is. On by default.
 *
 * Drawn for an admin shared conversations are offered to, and, once switched off, for any admin, so
 * the one who switched it off (and is no longer offered them) can switch it back on. Anyone else, and
 * a server that predates the setting, gets today's page.
 */
export function SharedConversationsSection() {
  const offered = useSharedConversations();
  const setting = useQuery(sharedConversationsSettingQueryOptions());
  const update = useMutation(
    updateSharedConversationsSettingMutationOptions(queryClient),
  );
  if (!setting.data || (!offered && setting.data.enabled)) return null;
  return (
    <PageSection title="Working together">
      {update.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(update.error)}
        </p>
      ) : null}
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Shared conversations</ItemTitle>
            <ItemDescription className="line-clamp-none">
              {setting.data.enabled
                ? "Everyone in the organization can start conversations with each other and Bots. A Bot there uses only the asker's own accounts."
                : "Off. Nobody can start or open a shared conversation."}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label="Shared conversations"
              checked={setting.data.enabled}
              disabled={update.isPending}
              onCheckedChange={(checked) => update.mutate({ enabled: checked })}
            />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
