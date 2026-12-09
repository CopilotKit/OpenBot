import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { ProactivityPage } from "@/components/suggestions/proactivity-page";

/** This Bot's Proactivity: what it raised, what it has learned is worth raising, and its check-ins. */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/proactivity")(
  {
    component: BotProactivityPage,
  },
);

function BotProactivityPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description="This Bot checks the apps it can read and tells you when something needs you. Say whether what it raises is useful, and it learns what's worth raising."
      title="Proactivity"
    >
      {(agent) => <ProactivityPage agentId={agent.id} />}
    </BotSubpage>
  );
}
