import { createFileRoute } from "@tanstack/react-router";
import { AddFocusScreen } from "@/components/bot-proactivity/add-focus-screen";
import { ProactivityScreen } from "@/components/bot-proactivity/proactivity-screen";
import { toBotSettings } from "./-bot-settings-address";

/** Add focus: one more thing a Bot watches, and what to look for there. From its Proactivity tab. */
export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/proactivity_/focuses/new",
)({
  // In the new design: the Bot's Proactivity, in its plan panel beside its chat.
  beforeLoad: ({ context, params }) =>
    toBotSettings(
      context.queryClient,
      params.agentId,
      "/proactivity/focuses/new",
    ),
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
