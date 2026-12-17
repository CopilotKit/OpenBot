import { createFileRoute } from "@tanstack/react-router";
import { BotAdminOnly } from "@/components/bot-connectors/bot-admin-only";
import { ConnectorsTab } from "@/components/bot-connectors/connectors-tab";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { searchTextEntry } from "@/lib/search-text";

/**
 * A Bot's Connectors (Bot admin): each app it uses, with one level per action, and its own computer.
 * Only where the server offers Bot admin (`useBotAdmin`); anywhere else the address leads to the
 * Bot's page. Bot admin's Bot page mounts the same `ConnectorsTab` as its Connectors tab.
 *
 * `?open=` is an app to show open, as after Add connector.
 */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/connectors")({
  component: ConnectorsPage,
  validateSearch: (search: Record<string, unknown>): { open?: string } => ({
    ...searchTextEntry("open", search.open),
  }),
});

function ConnectorsPage() {
  const { agentId } = Route.useParams();
  const { open } = Route.useSearch();
  return (
    <BotAdminOnly agentId={agentId}>
      <BotSubpage
        agentId={agentId}
        description="Choose what this Bot can do in each app, and whether it asks first."
        title="Connectors"
      >
        {(agent) => <ConnectorsTab agent={agent} open={open} />}
      </BotSubpage>
    </BotAdminOnly>
  );
}
