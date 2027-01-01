import {
  type BotSettingsPage,
  isBotSettingsPage,
  todaysBotPagePath,
} from "@openbot/shared/bot-settings-addresses";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { BotProfileRoutePage } from "@/components/bot-profile/page";
import { openInBotAdmin } from "@/lib/bot-admin/redirect";
import { useRedesign } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import { openMainChatMutationOptions } from "@/lib/main-chat/mutations";
import { searchTextEntry } from "@/lib/search-text";
import { toBotSettings } from "./-bot-settings-address";
import { redesignOffered } from "./-redesign-old-address";

/**
 * A Bot's page, and the address of every page of its settings.
 *
 * `?settings=<page>` (shared/bot-settings-addresses.ts) names a page of Bot settings. Where the new
 * design is offered it opens the person's main chat with the Bot, with Bot settings on that page
 * beside it (the chat's `?botSettings=`, which it takes off the address once the panel is open).
 * Anywhere else it opens today's page for it (`/bots/<id>/memory`), so one link works in both.
 *
 * Without it, this is today's Bot page, and where the new design is offered an old address: Bot
 * settings, after Bot Admin's Overview for whoever Bot Admin serves (`openInBotAdmin`).
 */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { settings?: BotSettingsPage; item?: string } => {
    if (!isBotSettingsPage(search.settings)) return {};
    // The one thing the page shows, where it shows one (a run's trace).
    const item = searchTextEntry("item", search.item);
    return { settings: search.settings, ...item };
  },
  beforeLoad: async ({ context, params, search }) => {
    const page = search.settings;
    if (page === undefined) {
      // Where Bot Admin is offered, whoever sets this Bot up opens it there.
      await openInBotAdmin(
        context.queryClient,
        params.agentId,
        "/bot-admin/$botId",
      );
      await toBotSettings(context.queryClient, params.agentId, "");
      return;
    }
    // The new design opens the Bot's chat (`OpenBotSettings`): never while a link is only hovered.
    if (await redesignOffered(context.queryClient)) return;
    // Today's page, with the one thing it shows where it names one (`?trace=<run>`).
    throw redirect({
      href: todaysBotPagePath(params.agentId, page, search.item),
      replace: true,
    });
  },
  component: BotProfilePage,
});

function BotProfilePage() {
  const { agentId } = Route.useParams();
  const { settings, item } = Route.useSearch();
  const redesign = useRedesign();
  if (settings !== undefined && redesign)
    return <OpenBotSettings agentId={agentId} item={item} page={settings} />;
  return <BotProfileRoutePage agentId={agentId} />;
}

/**
 * The person's main chat with the Bot (`openMainConversation`: the same one from every app and
 * device, started the first time, as the rail opens it), with Bot settings on `page` beside it. The
 * address is replaced, so Back doesn't land here again.
 */
function OpenBotSettings({
  agentId,
  page,
  item,
}: {
  agentId: string;
  page: BotSettingsPage;
  item?: string;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const open = useMutation(openMainChatMutationOptions(queryClient));
  const { mutate } = open;
  useEffect(() => {
    mutate(agentId, {
      onSuccess: (channel) =>
        void navigate({
          to: "/channel/$channelId",
          params: { channelId: channel.id },
          search: item
            ? { botSettings: page, botSettingsItem: item }
            : { botSettings: page },
          replace: true,
        }),
    });
  }, [agentId, page, item, mutate, navigate]);
  if (!open.error) return null;
  return (
    <p className="p-8 text-destructive text-sm" role="alert">
      {failureSaid(open.error)}
    </p>
  );
}
