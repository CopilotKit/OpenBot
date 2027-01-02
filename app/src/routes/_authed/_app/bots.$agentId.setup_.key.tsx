import { createFileRoute } from "@tanstack/react-router";
import { BotKeyPage } from "@/components/bot-profile/key-page";
import { toBotSettings } from "./-bot-settings-address";

/** A Bot's key, on a screen of its own under its Setup (lib/agents/key-link.ts). */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/setup_/key")({
  // In the new design: Connected agent, in Bot settings beside the Bot's chat.
  beforeLoad: ({ context, params }) =>
    toBotSettings(context.queryClient, params.agentId, "/setup/key"),
  component: KeyRoute,
});

function KeyRoute() {
  const { agentId } = Route.useParams();
  return <BotKeyPage agentId={agentId} />;
}
