import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { ReachingYou } from "@/components/delivery/reaching-you";
import { toBotSettings } from "./-bot-settings-address";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/reach")({
  // In the new design: Notifications, in Bot settings beside the Bot's chat.
  beforeLoad: ({ context, params }) =>
    toBotSettings(context.queryClient, params.agentId, "/reach"),
  component: ReachPage,
});

function ReachPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      // Names no way: which ways are on here is the page's to say (shared/feature-gates.ts `reachSentence`).
      description="Continue a conversation with this Bot outside OpenBot."
      title="Reaching you"
    >
      {(agent) => <ReachingYou agentId={agent.id} />}
    </BotSubpage>
  );
}
