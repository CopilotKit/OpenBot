import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { MemorySources } from "@/components/memory/sources";
import { deploymentOffersMemory } from "@/lib/deployment/queries";
import { toBotSettings } from "./-bot-settings-address";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/memory")({
  /*
   * The personal edition has no memory (see `offersMemory`). This page once held the Bot's
   * check-ins too, which are on its Routines page now, so an old link there opens that.
   */
  beforeLoad: async ({ context, params }) => {
    const offered = await deploymentOffersMemory(context.queryClient);
    // In the new design: Memory (or Routines), in Bot settings beside the Bot's chat.
    await toBotSettings(
      context.queryClient,
      params.agentId,
      offered ? "/memory" : "/routines",
    );
    if (!offered) {
      throw redirect({
        to: "/bots/$agentId/routines",
        params: { agentId: params.agentId },
        replace: true,
      });
    }
  },
  component: MemoryPage,
});

function MemoryPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description="Choose which connectors this Bot keeps records from."
      title="Memory"
    >
      {(agent) => (
        <>
          <p className="mt-6 text-muted-foreground text-sm">
            What your Bots remember about you is on the{" "}
            <Link className="underline underline-offset-4" to="/memory">
              Memory
            </Link>{" "}
            page.
          </p>
          <MemorySources agentId={agent.id} />
        </>
      )}
    </BotSubpage>
  );
}
