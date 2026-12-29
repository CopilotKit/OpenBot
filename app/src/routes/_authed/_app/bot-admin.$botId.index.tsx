import { createFileRoute } from "@tanstack/react-router";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { BotAdminOverview } from "@/components/bot-admin/overview";

/** A Bot's Overview in Bot Admin: its instructions and everything set on it, grouped. */
export const Route = createFileRoute("/_authed/_app/bot-admin/$botId/")({
  component: OverviewTab,
});

function OverviewTab() {
  const { botId } = Route.useParams();
  return (
    <BotAdminBotPage botId={botId} tab="overview">
      {(agent) => <BotAdminOverview agent={agent} />}
    </BotAdminBotPage>
  );
}
