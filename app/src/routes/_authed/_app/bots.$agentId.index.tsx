import {
  type BotSettingsPage,
  isBotSettingsPage,
  skillFileOf,
  todaysBotPagePath,
} from "@openbot/shared/bot-settings-addresses";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { BotProfileRoutePage } from "@/components/bot-profile/page";
import { botSettingsAddress } from "@/components/bot-settings/panel-address";
import { openInBotAdmin } from "@/lib/bot-admin/redirect";
import { useRedesign } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import { openMainChatMutationOptions } from "@/lib/main-chat/mutations";
import { searchTextEntry } from "@/lib/search-text";
import { searchWith } from "@/lib/sidebar-layout/panel-address";
import { toBotSettings } from "./-bot-settings-address";
import { redesignOffered } from "./-redesign-old-address";

/**
 * A Bot's page, and the address of every page of its settings.
 *
 * `?settings=<page>` (shared/bot-settings-addresses.ts) names a page of Bot settings. Where the new
 * design is offered it opens the person's main chat with the Bot, with Bot settings on that page
 * beside it, named in the side panel's own address (`?panel=bot-settings&panelView=<page>`), which
 * stays, so a reload or a copied link opens the same page. Anywhere else it opens today's page for
 * it (`/bots/<id>/memory`), so one link works in both. With `settings=instructionsFile`, `?file=`
 * names a skill's file (`botFilePath`): the panel's skill file, or Bot admin's Instructions &
 * skills tab on that file today.
 *
 * Without it, this is today's Bot page, and where the new design is offered an old address: Bot
 * settings, after Bot Admin's Overview for whoever Bot Admin serves (`openInBotAdmin`).
 */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { settings?: BotSettingsPage; file?: string; item?: string } => {
    if (!isBotSettingsPage(search.settings)) return {};
    // A skill's file, on the Bot's files' page (`botFilePath`).
    const file =
      search.settings === "instructionsFile" &&
      typeof search.file === "string" &&
      skillFileOf(search.file)
        ? search.file
        : undefined;
    // The one thing the page shows, where it shows one (a run's trace).
    const item = searchTextEntry("item", search.item);
    return file
      ? { settings: search.settings, file, ...item }
      : { settings: search.settings, ...item };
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
    // A skill's file is today's Bot admin's, with the same `?file=` (where Bot admin isn't offered,
    // its own route sends it on to the Bots list).
    if (search.file)
      throw redirect({
        to: "/bot-admin/$botId/skills",
        params: { botId: params.agentId },
        search: { file: search.file },
        replace: true,
      });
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
  const { settings, file, item } = Route.useSearch();
  const redesign = useRedesign();
  if (settings !== undefined && redesign)
    return (
      <OpenBotSettings
        agentId={agentId}
        file={file}
        item={item}
        page={settings}
      />
    );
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
  file,
  item,
}: {
  agentId: string;
  page: BotSettingsPage;
  /** A skill's file to open on the Bot's files' page. */
  file?: string;
  /** The one thing the page shows, where it shows one: a run's trace names its run. */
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
          // The side panel's own address (lib/sidebar-layout/panel-address.ts): it opens the page,
          // and keeps it through a reload, Back and Forward, and a copied link.
          search: searchWith(
            {},
            botSettingsAddress(agentId, { page, file, item }),
          ) as never,
          replace: true,
        }),
    });
  }, [agentId, page, file, item, mutate, navigate]);
  if (!open.error) return null;
  return (
    <p className="p-8 text-destructive text-sm" role="alert">
      {failureSaid(open.error)}
    </p>
  );
}
