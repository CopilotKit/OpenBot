import { createFileRoute } from "@tanstack/react-router";
import { InstructionsSkillsTab } from "@/components/bot-admin/instructions-skills/tab";
import { useLearnedRoot } from "@/components/bot-admin/learned-tree";
import { SkillsSections } from "@/components/bot-profile/access";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { openInBotAdmin } from "@/lib/bot-admin/redirect";

/** This Bot's Skills: yours on it, one switch each, and every skill it has. */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/skills")({
  beforeLoad: ({ context, params }) =>
    openInBotAdmin(
      context.queryClient,
      params.agentId,
      "/bot-admin/$botId/skills",
    ),
  component: SkillsPage,
});

function SkillsPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description="Choose which of your skills this Bot has. Type / and a skill's name to give it that instruction."
      title="Skills"
    >
      {(agent) => (
        <>
          <SkillsSections agent={agent} />
          <LearnedStandIn botId={agent.id} />
        </>
      )}
    </BotSubpage>
  );
}

/*
 * STAND-IN MOUNT, DROPPED AT THE REBASE ONTO SLICE 5: slice 5's Instructions and skills tab is where
 * learned/ lives. Until that tab is on main, the learned/ root is drawn here, only in Bot admin, so it
 * can be looked at in the real app.
 */
function LearnedStandIn({ botId }: { botId: string }) {
  const learned = useLearnedRoot(botId);
  if (!learned) return null;
  return (
    <section className="mt-12" data-stand-in="instructions-skills">
      <InstructionsSkillsTab botId={botId} extraRoots={[learned]} />
    </section>
  );
}
