import { createFileRoute } from "@tanstack/react-router";
import { ConnectorToolsPage } from "@/components/connections/connector-pages";

/**
 * Connectors → an app → Tools: each of the app's actions, and when the person's Bots ask before
 * using it. Opened from the app's page in the new design.
 */
export const Route = createFileRoute("/_authed/_app/connections/$key_/tools/")({
  component: ToolsRoute,
  staticData: { settings: "connectors" },
});

function ToolsRoute() {
  const { key } = Route.useParams();
  return <ConnectorToolsPage appKey={key} />;
}
