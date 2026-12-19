import { createFileRoute } from "@tanstack/react-router";
import { BotProfileRoutePage } from "@/components/bot-profile/page";
import { openInBotAdmin } from "@/lib/bot-admin/redirect";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/")({
  // Where Bot Admin is offered, whoever sets this Bot up opens it there.
  beforeLoad: ({ context, params }) =>
    openInBotAdmin(context.queryClient, params.agentId, "/bot-admin/$botId"),
  component: BotProfilePage,
});

function BotProfilePage() {
  const { agentId } = Route.useParams();
  return <BotProfileRoutePage agentId={agentId} />;
}
