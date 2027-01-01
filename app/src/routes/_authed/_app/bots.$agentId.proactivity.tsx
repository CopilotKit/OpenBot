import { createFileRoute } from "@tanstack/react-router";
import { BotProactivity } from "@/components/bot-proactivity/bot-proactivity";
import { BotPage } from "@/components/bot-profile/bot-tabs";
import { openInBotAdmin } from "@/lib/bot-admin/redirect";

/**
 * A Bot's Proactivity tab: everything about how it watches and tells you. The address is the one
 * its Proactivity page always had, so every link to that page opens the tab. In the new design the
 * controls are in the side panel's Proactivity, which this address opens.
 */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/proactivity")(
  {
    // In Bot Admin, proactivity is on the Routines & triggers tab.
    beforeLoad: ({ context, params }) =>
      openInBotAdmin(
        context.queryClient,
        params.agentId,
        "/bot-admin/$botId/routines",
      ),
    component: BotProactivityPage,
  },
);

function BotProactivityPage() {
  const { agentId } = Route.useParams();
  return (
    <BotPage agentId={agentId} tab="proactivity">
      {(agent) => <BotProactivity agent={agent} openNow />}
    </BotPage>
  );
}
