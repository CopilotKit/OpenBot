import { createFileRoute } from "@tanstack/react-router";
import { AddFocusScreen } from "@/components/bot-proactivity/add-focus-screen";
import { ProactivityScreen } from "@/components/bot-proactivity/proactivity-screen";

/** Add focus: one more thing a Bot watches, and what to look for there. From its Proactivity tab. */
export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/proactivity_/focuses/new",
)({
  component: AddFocusPage,
});

function AddFocusPage() {
  const { agentId } = Route.useParams();
  return (
    <ProactivityScreen
      agentId={agentId}
      description="Tell this Bot one more thing to watch. It tells you when something there needs you."
      title="Add focus"
    >
      {(agent) => <AddFocusScreen agent={agent} />}
    </ProactivityScreen>
  );
}
