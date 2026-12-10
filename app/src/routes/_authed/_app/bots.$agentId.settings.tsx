import { createFileRoute } from "@tanstack/react-router";
import { BotSettingsRoutePage } from "@/components/bot-profile/page";

/** A Bot's Settings tab: Routines, Memory, Skills, Apps, Computer, Approvals, Setup and the rest. */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/settings")({
  component: BotSettingsPage,
});

function BotSettingsPage() {
  const { agentId } = Route.useParams();
  return <BotSettingsRoutePage agentId={agentId} />;
}
