import { createFileRoute } from "@tanstack/react-router";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { SkillsSections } from "@/components/bot-profile/access";

/**
 * A Bot's Instructions & skills tab in Bot Admin. Today its skills, as the Bot's Skills page draws
 * them; its instructions are on Overview and open Setup. The file view of both comes with the
 * instructions and skills editor.
 */
export const Route = createFileRoute("/_authed/_app/bot-admin/$botId/skills")({
  component: SkillsTab,
});

function SkillsTab() {
  const { botId } = Route.useParams();
  return (
    <BotAdminBotPage botId={botId} tab="skills">
      {(agent) => <SkillsSections agent={agent} />}
    </BotAdminBotPage>
  );
}
