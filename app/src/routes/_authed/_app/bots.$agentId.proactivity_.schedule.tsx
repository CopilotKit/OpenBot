import { createFileRoute } from "@tanstack/react-router";
import { PROACTIVITY_PAGE_WORDS } from "@/components/bot-proactivity/page-words";
import { ProactivityScreen } from "@/components/bot-proactivity/proactivity-screen";
import { ScheduleScreen } from "@/components/bot-proactivity/schedule-screen";
import { toBotSettings } from "./-bot-settings-address";

/** How often a Bot looks: its own schedule, or its Chief of Staff's. From its Proactivity tab. */
export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/proactivity_/schedule",
)({
  // In the new design: this page of the Bot's Proactivity, in its plan panel beside its chat.
  beforeLoad: ({ context, params }) =>
    toBotSettings(context.queryClient, params.agentId, "/proactivity/schedule"),
  component: SchedulePage,
});

function SchedulePage() {
  const { agentId } = Route.useParams();
  return (
    <ProactivityScreen agentId={agentId} {...PROACTIVITY_PAGE_WORDS.schedule}>
      {(agent) => <ScheduleScreen agent={agent} />}
    </ProactivityScreen>
  );
}
