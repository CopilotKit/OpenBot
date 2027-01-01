import { createFileRoute } from "@tanstack/react-router";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { BotAdminConnectorsTab } from "@/components/bot-admin/tabs";
import { searchTextEntry } from "@/lib/search-text";
import { botAdminTabToBotSettings } from "./-bot-settings-address";

/**
 * A Bot's Connectors tab in Bot Admin: each app it uses with a level per action, the apps people
 * asked for, and its private computer; then the person's own apps on it and their approval rules.
 *
 * `?open=` is an app to show open, as after Add connector. In the new design the address opens the
 * Bot's Plugins in Bot settings instead (`botAdminTabToBotSettings`).
 */
export const Route = createFileRoute(
  "/_authed/_app/bot-admin/$botId/connectors",
)({
  beforeLoad: ({ context, params }) =>
    botAdminTabToBotSettings(context.queryClient, params.botId, "connectors"),
  component: ConnectorsTab,
  validateSearch: (search: Record<string, unknown>): { open?: string } => ({
    ...searchTextEntry("open", search.open),
  }),
});

function ConnectorsTab() {
  const { botId } = Route.useParams();
  const { open } = Route.useSearch();
  return (
    <BotAdminBotPage botId={botId} tab="connectors">
      {(agent) => <BotAdminConnectorsTab agent={agent} open={open} />}
    </BotAdminBotPage>
  );
}
