import { createFileRoute } from "@tanstack/react-router";
import { ProactivityScreen } from "@/components/bot-proactivity/proactivity-screen";
import { LearnedNote } from "@/components/suggestions/proactivity-page";

/**
 * What a Bot has learned is and isn't worth raising for the person, on a screen of its own: a
 * free-text note gets one. Opened from its Proactivity tab.
 */
export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/proactivity_/learned",
)({
  component: LearnedPage,
});

function LearnedPage() {
  const { agentId } = Route.useParams();
  return (
    <ProactivityScreen
      agentId={agentId}
      description="It reads this every time it looks. Change anything that's wrong, one point a line."
      title="What it has learned"
    >
      {(agent) => <LearnedNote agentId={agent.id} titled={false} />}
    </ProactivityScreen>
  );
}
