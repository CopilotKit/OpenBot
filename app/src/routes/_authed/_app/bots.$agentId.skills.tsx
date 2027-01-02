import { createFileRoute } from "@tanstack/react-router";
import { SkillsSections } from "@/components/bot-profile/access";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { openInBotAdmin } from "@/lib/bot-admin/redirect";
import { toBotSettings } from "./-bot-settings-address";

/**
 * This Bot's Skills: yours on it, one switch each, and every skill it has. Whoever sets the Bot up
 * opens its Instructions & skills tab in Bot admin instead, where learned/ is too; anybody else reads
 * determined/ and learned/ on the Bot's Instructions & skills page.
 */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/skills")({
  beforeLoad: async ({ context, params }) => {
    await openInBotAdmin(
      context.queryClient,
      params.agentId,
      "/bot-admin/$botId/skills",
    );
    await toBotSettings(context.queryClient, params.agentId, "/skills");
  },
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
      {(agent) => <SkillsSections agent={agent} />}
    </BotSubpage>
  );
}
