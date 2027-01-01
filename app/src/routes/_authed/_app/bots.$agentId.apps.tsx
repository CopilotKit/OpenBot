import { CONNECTORS_PAGE } from "@openbot/shared/connectors-page";
import { createFileRoute } from "@tanstack/react-router";
import { AppsSections } from "@/components/bot-profile/access";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { openInBotAdmin } from "@/lib/bot-admin/redirect";
import { toBotSettings } from "./-bot-settings-address";

/** This Bot's Apps: yours it may use, and every app it holds with whether it's ready for you. */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/apps")({
  beforeLoad: async ({ context, params }) => {
    await openInBotAdmin(
      context.queryClient,
      params.agentId,
      "/bot-admin/$botId/connectors",
    );
    await toBotSettings(context.queryClient, params.agentId, "/apps");
  },
  component: AppsPage,
});

function AppsPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description={`Manage the connectors this Bot can use. Connect your accounts on ${CONNECTORS_PAGE}.`}
      title="Connectors"
    >
      {(agent) => <AppsSections agent={agent} />}
    </BotSubpage>
  );
}
