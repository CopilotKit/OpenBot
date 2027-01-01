import { createFileRoute } from "@tanstack/react-router";
import { BotActivitySections } from "@/components/bot-profile/activity";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { openInBotAdmin } from "@/lib/bot-admin/redirect";
import { toBotSettings } from "./-bot-settings-address";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/activity")({
  beforeLoad: async ({ context, params }) => {
    await openInBotAdmin(
      context.queryClient,
      params.agentId,
      "/bot-admin/$botId/activity",
    );
    await toBotSettings(context.queryClient, params.agentId, "/activity");
  },
  component: ActivityPage,
});

/**
 * The tasks, routines and goals this Bot is doing, has lined up and has finished, on a page of its
 * own, and a row to every action it took. On the Bot's own page the three lists ran on for screens
 * and pushed its settings out of reach; there, one row counts them and opens this.
 */
function ActivityPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description="Review the tasks, routines and goals this Bot is running, has scheduled and has finished."
      // Opened from the Bot's Overview, where its activity is counted.
      tab="overview"
      title="Activity"
    >
      {(agent) => <BotActivitySections agentId={agent.id} />}
    </BotSubpage>
  );
}
