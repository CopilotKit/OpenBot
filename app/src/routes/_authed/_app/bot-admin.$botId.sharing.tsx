import { createFileRoute } from "@tanstack/react-router";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { SharingSections } from "@/components/bot-profile/sharing";

/** A Bot's Sharing tab in Bot Admin: who can use it, as its Sharing page draws it today. */
export const Route = createFileRoute("/_authed/_app/bot-admin/$botId/sharing")({
  component: SharingTab,
});

function SharingTab() {
  const { botId } = Route.useParams();
  return (
    <BotAdminBotPage botId={botId} tab="sharing">
      {(agent) => <SharingSections agent={agent} />}
    </BotAdminBotPage>
  );
}
