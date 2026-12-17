import { createFileRoute } from "@tanstack/react-router";
import { BotSettingsRoutePage } from "@/components/bot-profile/page";
import { openInBotAdmin } from "@/lib/bot-admin/redirect";

/** A Bot's Settings tab: Routines, Memory, Skills, Apps, Computer, Approvals, Setup and the rest. */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/settings")({
  // In Bot Admin, the same rows are on the Bot's Overview.
  beforeLoad: ({ context, params }) =>
    openInBotAdmin(context.queryClient, params.agentId, "/bot-admin/$botId"),
  component: BotSettingsPage,
});

function BotSettingsPage() {
  const { agentId } = Route.useParams();
  return <BotSettingsRoutePage agentId={agentId} />;
}
