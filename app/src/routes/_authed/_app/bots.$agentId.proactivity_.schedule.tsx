import { createFileRoute } from "@tanstack/react-router";
import { ProactivityScreen } from "@/components/bot-proactivity/proactivity-screen";
import { ScheduleScreen } from "@/components/bot-proactivity/schedule-screen";

/** How often a Bot looks: its own schedule, or its Chief of Staff's. From its Proactivity tab. */
export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/proactivity_/schedule",
)({
  component: SchedulePage,
});

function SchedulePage() {
  const { agentId } = Route.useParams();
  return (
    <ProactivityScreen
      agentId={agentId}
      description="Choose how often this Bot looks. Events in When it looks wake it in between."
      title="Schedule"
    >
      {(agent) => <ScheduleScreen agent={agent} />}
    </ProactivityScreen>
  );
}
