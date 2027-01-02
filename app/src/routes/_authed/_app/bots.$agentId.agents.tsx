import { createFileRoute, redirect } from "@tanstack/react-router";
import { toBotSettings } from "./-bot-settings-address";

/**
 * A Bot has no Agents page. The address stays for old links and leads to the Bot's page; in the new
 * design, to Bot settings.
 */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/agents")({
  beforeLoad: async ({ context, params }) => {
    await toBotSettings(context.queryClient, params.agentId, "/agents");
    throw redirect({
      to: "/bots/$agentId",
      params: { agentId: params.agentId },
      replace: true,
    });
  },
});
