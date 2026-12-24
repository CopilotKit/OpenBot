import { createFileRoute } from "@tanstack/react-router";
import { AddEventScreen } from "@/components/bot-proactivity/add-event-screen";
import { ProactivityScreen } from "@/components/bot-proactivity/proactivity-screen";

/**
 * Add event: an app event that wakes a Bot between its scheduled looks, with an optional condition in
 * plain words, tested against recent real events before it is saved. From its Proactivity tab.
 */
export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/proactivity_/events/new",
)({
  component: AddEventPage,
});

function AddEventPage() {
  const { agentId } = Route.useParams();
  return (
    <ProactivityScreen
      agentId={agentId}
      description="Choose an event from a connector to wake this Bot between its scheduled checks."
      title="Add event"
    >
      {(agent) => <AddEventScreen agent={agent} />}
    </ProactivityScreen>
  );
}
