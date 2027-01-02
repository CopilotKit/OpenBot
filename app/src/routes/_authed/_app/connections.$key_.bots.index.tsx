import { createFileRoute } from "@tanstack/react-router";
import { ConnectorBotsPage } from "@/components/connections/connector-pages";

/**
 * Connectors → an app → Bot access: which of the person's own Bots use their account at the app, one
 * switch each, and the Bots an admin gave it. Opened from the app's page in the new design.
 */
export const Route = createFileRoute("/_authed/_app/connections/$key_/bots/")({
  component: BotAccessRoute,
  staticData: { settings: "connectors" },
});

function BotAccessRoute() {
  const { key } = Route.useParams();
  return <ConnectorBotsPage appKey={key} />;
}
