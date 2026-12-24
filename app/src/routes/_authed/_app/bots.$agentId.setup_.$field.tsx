import { createFileRoute } from "@tanstack/react-router";
import { BotSetupFieldPage } from "@/components/bot-profile/setup-fields";

/**
 * One text field of a Bot's Setup (Name, Title, What it does, Instructions, Agent URL), on a screen
 * of its own. Its key has a screen of its own too, `setup_.key.tsx`, which is matched first.
 */
export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/setup_/$field",
)({
  component: FieldRoute,
});

function FieldRoute() {
  const { agentId, field } = Route.useParams();
  return <BotSetupFieldPage agentId={agentId} slug={field} />;
}
