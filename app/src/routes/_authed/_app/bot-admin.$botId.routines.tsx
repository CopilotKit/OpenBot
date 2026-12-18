import { createFileRoute } from "@tanstack/react-router";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { BotAdminRoutinesTab } from "@/components/bot-admin/routines-tab";

/**
 * A Bot's Routines & triggers tab in Bot Admin: everything that starts it on its own, whoever set it
 * up, then what it watches and tells you about (its proactivity).
 */
export const Route = createFileRoute("/_authed/_app/bot-admin/$botId/routines")(
  {
    component: RoutinesTab,
  },
);

function RoutinesTab() {
  const { botId } = Route.useParams();
  return (
    <BotAdminBotPage botId={botId} tab="routines">
      {(agent) => <BotAdminRoutinesTab agent={agent} />}
    </BotAdminBotPage>
  );
}
