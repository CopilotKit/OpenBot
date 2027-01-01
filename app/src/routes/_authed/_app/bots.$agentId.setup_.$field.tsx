import { createFileRoute } from "@tanstack/react-router";
import { BotSetupFieldPage } from "@/components/bot-profile/setup-fields";
import { setupFieldToBotSettings } from "./-bot-settings-address";

/**
 * One text field of a Bot's Setup (Name, Title, What it does, Instructions, Agent URL), on a screen
 * of its own. Its key has a screen of its own too, `setup_.key.tsx`, which is matched first.
 */
export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/setup_/$field",
)({
  // In the new design: the Bot settings page the field is edited on.
  beforeLoad: ({ context, params }) =>
    setupFieldToBotSettings(context.queryClient, params.agentId, params.field),
  component: FieldRoute,
});

function FieldRoute() {
  const { agentId, field } = Route.useParams();
  return <BotSetupFieldPage agentId={agentId} slug={field} />;
}
