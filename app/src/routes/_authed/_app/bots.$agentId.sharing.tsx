import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { SharingSections } from "@/components/bot-profile/sharing";
import { openInBotAdmin } from "@/lib/bot-admin/redirect";
import { toBotSettings } from "./-bot-settings-address";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/sharing")({
  beforeLoad: async ({ context, params }) => {
    await openInBotAdmin(
      context.queryClient,
      params.agentId,
      "/bot-admin/$botId/sharing",
    );
    await toBotSettings(context.queryClient, params.agentId, "/sharing");
  },
  component: SharingPage,
});

function SharingPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description="Choose who can use this Bot. Each person’s conversations with it are private."
      title="Sharing"
    >
      {(agent) => <SharingSections agent={agent} />}
    </BotSubpage>
  );
}
