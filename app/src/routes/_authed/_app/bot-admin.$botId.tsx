import { createFileRoute, redirect } from "@tanstack/react-router";
import { type AgentProfile, agentQueryOptions } from "@/lib/agents/queries";
import { administers } from "@/lib/bot-admin/access";

/**
 * A Bot in Bot Admin, and its six tabs below. Only for whoever sets the Bot up (`administers`):
 * anybody else it is shared with opens its own page, where they use it. A Bot that can't be read
 * stays here, where its tab says so.
 */
export const Route = createFileRoute("/_authed/_app/bot-admin/$botId")({
  beforeLoad: async ({ context, params }) => {
    let agent: AgentProfile;
    try {
      agent = await context.queryClient.ensureQueryData(
        agentQueryOptions(params.botId),
      );
    } catch {
      return;
    }
    if (!administers(agent))
      throw redirect({
        to: "/bots/$agentId",
        params: { agentId: params.botId },
        replace: true,
      });
  },
});
