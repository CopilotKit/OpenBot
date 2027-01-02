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
import { ClientError } from "@/lib/client";
import { useSharedConversations } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import {
  sharedConversationsSettingQueryOptions,
  updateSharedConversationsSettingMutationOptions,
} from "@/lib/shared-conversations/setting";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/** A server that predates the setting, or doesn't offer it here: it has no such address. */
function notServed(error: unknown): boolean {
  return error instanceof ClientError && error.status === 404;
}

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
  /*
   * Not read yet: an admin it is offered to is shown why the switch isn't there (couldn't load, or
   * loading). Anyone else has nothing here until it reads Off, and a server that predates the setting
   * answers no once (`retry: false`): today's page, as before.
   */
  if (setting.data === undefined)
    return offered && !notServed(setting.error) ? (
      <PageSection title="Working together">
        <NotReadYet
          className="mt-4"
          loading="Loading the shared conversations setting"
          read={setting}
          said="Couldn't load the shared conversations setting. Try again in a moment."
        />
      </PageSection>
    ) : null;
  if (!offered && setting.data.enabled) return null;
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
