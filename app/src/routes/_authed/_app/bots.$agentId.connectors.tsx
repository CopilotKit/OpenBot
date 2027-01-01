import { createFileRoute } from "@tanstack/react-router";
import { BotAdminOnly } from "@/components/bot-connectors/bot-admin-only";
import { ConnectorsTab } from "@/components/bot-connectors/connectors-tab";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { openInBotAdmin } from "@/lib/bot-admin/redirect";
import { searchTextEntry } from "@/lib/search-text";
import { toBotSettings } from "./-bot-settings-address";

/**
 * A Bot's Connectors (Bot admin): each app it uses, with one level per action, and its own computer.
 * Only where the server offers Bot admin (`useBotAdmin`); anywhere else the address leads to the
 * Bot's page. Whoever sets the Bot up opens its Connectors tab in Bot admin instead, with the app
 * asked for still open, so a link here (Add connector's way back, a card in a conversation) lands
 * where the rest of the Bot is.
 *
 * `?open=` is an app to show open, as after Add connector.
 */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/connectors")({
  beforeLoad: async ({ context, params, search }) => {
    await openInBotAdmin(
      context.queryClient,
      params.agentId,
      "/bot-admin/$botId/connectors",
      search.open ? { open: search.open } : undefined,
    );
    await toBotSettings(context.queryClient, params.agentId, "/connectors");
  },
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
        description="Choose what this Bot can do through each connector, and whether it asks first."
        title="Connectors"
      >
        {(agent) => <ConnectorsTab agent={agent} open={open} />}
      </BotSubpage>
    </BotAdminOnly>
  );
}
