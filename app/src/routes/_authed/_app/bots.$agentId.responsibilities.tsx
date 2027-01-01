import { createFileRoute, redirect } from "@tanstack/react-router";
import { toBotSettings } from "./-bot-settings-address";

/** A Bot's goals are rows of its Routines list now; in the new design, of its plan panel's. */
export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/responsibilities",
)({
  beforeLoad: async ({ context, params }) => {
    await toBotSettings(
      context.queryClient,
      params.agentId,
      "/responsibilities",
    );
    throw redirect({
      to: "/bots/$agentId/routines",
      params: { agentId: params.agentId },
      replace: true,
    });
  },
});
