import { createFileRoute } from "@tanstack/react-router";
import { ProactivityScreen } from "@/components/bot-proactivity/proactivity-screen";
import { ReportsToScreen } from "@/components/bot-proactivity/reports-to-screen";

/** Who a Bot tells what it finds: your Chief of Staff, or you directly. From its Proactivity tab. */
export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/proactivity_/reports-to",
)({
  component: ReportsToPage,
});

function ReportsToPage() {
  const { agentId } = Route.useParams();
  return (
    <ProactivityScreen
      agentId={agentId}
      description="Choose who this Bot tells when something needs you."
      title="Reports to"
    >
      {(agent) => <ReportsToScreen agent={agent} />}
    </ProactivityScreen>
  );
}
