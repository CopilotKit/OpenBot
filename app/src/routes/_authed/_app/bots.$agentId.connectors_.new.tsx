import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { AddConnector } from "@/components/bot-connectors/add-connector";
import { BotAdminOnly } from "@/components/bot-connectors/bot-admin-only";
import { PageShell } from "@/components/layout/page-shell";
import { agentQueryOptions } from "@/lib/agents/queries";
import { loadFailure } from "@/lib/load-failure";
import { botAdminTabToBotSettings } from "./-bot-settings-address";

/**
 * Add connector (Bot admin): an app the organization added, put on this Bot with every action at its
 * default level. Back leads to the Bot's Connectors. Only where the server offers Bot admin. In the
 * new design the address opens the Bot's Plugins in Bot settings, whose Add connector lists the same
 * apps (`botAdminTabToBotSettings`).
 */
export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/connectors_/new",
)({
  beforeLoad: ({ context, params }) =>
    botAdminTabToBotSettings(
      context.queryClient,
      params.agentId,
      "connectors",
    ),
  component: AddConnectorPage,
});

function AddConnectorPage() {
  const { agentId } = Route.useParams();
  const agent = useQuery(agentQueryOptions(agentId));
  return (
    <BotAdminOnly agentId={agentId}>
      <PageShell
        backButton={{
          label: "Connectors",
          linkProps: { params: { agentId }, to: "/bots/$agentId/connectors" },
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
          <AddConnector agent={agent.data} />
        )}
      </PageShell>
    </BotAdminOnly>
  );
}
