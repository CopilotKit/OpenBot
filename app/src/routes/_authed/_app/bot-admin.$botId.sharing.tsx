import { createFileRoute } from "@tanstack/react-router";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { BotAdminSharingTab } from "@/components/bot-admin/tabs";
import { botAdminTabToBotSettings } from "./-bot-settings-address";

/**
 * A Bot's Sharing tab in Bot Admin: who can use it and where it is published, then whether its
 * conversations and what it learns are shared, and with whom. A new Bot opens here. In the new design
 * the address opens the Bot's Sharing in Bot settings instead (`botAdminTabToBotSettings`).
 */
export const Route = createFileRoute("/_authed/_app/bot-admin/$botId/sharing")({
  beforeLoad: ({ context, params }) =>
    botAdminTabToBotSettings(context.queryClient, params.botId, "sharing"),
  component: SharingTab,
});

function SharingTab() {
  const { botId } = Route.useParams();
  return (
    <BotAdminBotPage botId={botId} tab="sharing">
      {(agent) => <BotAdminSharingTab agent={agent} />}
    </BotAdminBotPage>
  );
}
