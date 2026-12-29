import { createFileRoute } from "@tanstack/react-router";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { BotAdminSkillsTab } from "@/components/bot-admin/tabs";
import { searchTextEntry } from "@/lib/search-text";

/**
 * A Bot's Instructions & skills tab in Bot Admin: INSTRUCTIONS.md and its skills as a tree beside
 * the open file (determined/, then learned/), then the person's own skills on it. Wide, for the tree
 * and the file side by side.
 *
 * `?file=` is the open file's path in the tree ("determined/INSTRUCTIONS.md").
 */
export const Route = createFileRoute("/_authed/_app/bot-admin/$botId/skills")({
  component: SkillsTab,
  validateSearch: (search: Record<string, unknown>): { file?: string } => ({
    ...searchTextEntry("file", search.file),
  }),
});

function SkillsTab() {
  const { botId } = Route.useParams();
  return (
    <BotAdminBotPage botId={botId} tab="skills" width="wide">
      {(agent) => <BotAdminSkillsTab agent={agent} />}
    </BotAdminBotPage>
  );
}
