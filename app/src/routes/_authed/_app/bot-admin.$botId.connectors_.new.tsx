import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { AddConnector } from "@/components/bot-connectors/add-connector";
import { PageShell } from "@/components/layout/page-shell";
import { agentQueryOptions } from "@/lib/agents/queries";
import { loadFailure } from "@/lib/load-failure";

/**
 * Add connector in Bot admin: an app the organization added, put on this Bot with every action at
 * its default level. Back, and adding, lead to the Bot's Connectors tab in Bot admin, so the Bot
 * admin stays where they were working. Bot admin's own routes above say who may open it.
 */
export const Route = createFileRoute(
  "/_authed/_app/bot-admin/$botId/connectors_/new",
)({ component: AddConnectorPage });

function AddConnectorPage() {
  const { botId } = Route.useParams();
  const agent = useQuery(agentQueryOptions(botId));
  return (
    <PageShell
      backButton={{
        label: "Connectors",
        linkProps: { params: { botId }, to: "/bot-admin/$botId/connectors" },
      }}
      description="Reads and ordinary changes start Allowed, sending and sharing Ask first, and deleting Off."
      title="Add connector"
    >
      {agent.isPending ? null : agent.error ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            agent.error,
            "Couldn't open this Bot. It may not be shared with you.",
          )}
        </p>
      ) : (
        <AddConnector agent={agent.data} place="bot-admin" />
      )}
    </PageShell>
  );
}
