import { createFileRoute } from "@tanstack/react-router";
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { BotPage } from "@/components/bot-profile/bot-tabs";
import { openInBotAdmin } from "@/lib/bot-admin/redirect";
import { toBotSettings } from "./-bot-settings-address";

/**
 * A Bot's Proactivity tab: everything about how it watches and tells you. The address is the one
 * its Proactivity page always had, so every link to that page opens the tab.
 */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/proactivity")(
  {
    // In Bot Admin, proactivity is on the Routines & triggers tab.
    beforeLoad: async ({ context, params }) => {
      await openInBotAdmin(
        context.queryClient,
        params.agentId,
        "/bot-admin/$botId/routines",
      );
      await toBotSettings(context.queryClient, params.agentId, "/proactivity");
    },
    component: BotProactivityPage,
  },
);

function BotProactivityPage() {
  const { agentId } = Route.useParams();
  return (
    <BotPage agentId={agentId} tab="proactivity">
      {(agent) => <ProactivityTab agent={agent} />}
    </BotPage>
  );
}
