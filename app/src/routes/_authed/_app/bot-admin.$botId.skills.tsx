import { skillFileOf } from "@openbot/shared/bot-settings-addresses";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { BotAdminSkillsTab } from "@/components/bot-admin/tabs";
import { searchTextEntry } from "@/lib/search-text";
import { redesignOffered } from "./-redesign-old-address";

/**
 * A Bot's Instructions & skills tab in Bot Admin: INSTRUCTIONS.md and its skills as a tree beside
 * the open file (determined/, then learned/), then the person's own skills on it. Wide, for the tree
 * and the file side by side.
 *
 * In the new design the Bot's files are in Bot settings, under Setup's Instructions, so the address
 * opens INSTRUCTIONS.md there (`?settings=instructionsFile`, shared/bot-settings-addresses.ts), and
 * every link to the tab (a card in a conversation, Overview's Instructions, a bookmark) lands on it.
 *
 * `?file=` is the open file's path in the tree ("determined/INSTRUCTIONS.md").
 */
export const Route = createFileRoute("/_authed/_app/bot-admin/$botId/skills")({
  beforeLoad: async ({ context, params, search }) => {
    if (!(await redesignOffered(context.queryClient))) return;
    // A skill's file opens on its own page there (`botFilePath`), with the same `?file=`.
    const file =
      search.file && skillFileOf(search.file) ? search.file : undefined;
    throw redirect({
      to: "/bots/$agentId",
      params: { agentId: params.botId },
      search: file
        ? { settings: "instructionsFile", file }
        : { settings: "instructionsFile" },
      replace: true,
    });
  },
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
