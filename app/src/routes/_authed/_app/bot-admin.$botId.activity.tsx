import { createFileRoute } from "@tanstack/react-router";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { BotActivitySections } from "@/components/bot-profile/activity";

/** A Bot's Activity tab in Bot Admin: what it is doing, has lined up and has finished. */
export const Route = createFileRoute("/_authed/_app/bot-admin/$botId/activity")(
  {
    component: ActivityTab,
  },
);

function ActivityTab() {
  const { botId } = Route.useParams();
  return (
    <BotAdminBotPage botId={botId} tab="activity">
      {(agent) => <BotActivitySections agentId={agent.id} />}
    </BotAdminBotPage>
  );
}
