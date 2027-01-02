import { createFileRoute } from "@tanstack/react-router";
import { BotAdminOnly } from "@/components/bot-admin/bot-admin-only";
import { InstructionsSkillsTab } from "@/components/bot-admin/instructions-skills/tab";
import { useLearnedRoot } from "@/components/bot-admin/learned-tree";
import { BotPage } from "@/components/bot-profile/bot-tabs";
import { openInBotAdmin } from "@/lib/bot-admin/redirect";
import { searchTextEntry } from "@/lib/search-text";
import { toBotSettings } from "./-bot-settings-address";

/**
 * A Bot's Instructions & skills (Bot Admin): its INSTRUCTIONS.md and the skills Bot admins wrote, as a
 * tree beside the open file. Only where the server offers Bot Admin (`useBotAdmin`); anywhere else the
 * address leads to the Bot's page. Whoever sets the Bot up opens its Instructions & skills tab in Bot
 * admin instead, on the same file.
 *
 * `?file=` is the open file's path in the tree ("determined/INSTRUCTIONS.md").
 */
export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/instructions",
)({
  beforeLoad: async ({ context, params, search }) => {
    await openInBotAdmin(
      context.queryClient,
      params.agentId,
      "/bot-admin/$botId/skills",
      search.file ? { file: search.file } : undefined,
    );
    await toBotSettings(context.queryClient, params.agentId, "/instructions");
  },
  component: BotInstructionsPage,
  validateSearch: (search: Record<string, unknown>): { file?: string } => ({
    ...searchTextEntry("file", search.file),
  }),
});

function BotInstructionsPage() {
  const { agentId } = Route.useParams();
  return (
    <BotAdminOnly agentId={agentId}>
      <BotPage agentId={agentId} tab="instructions" width="wide">
        {() => <Tree botId={agentId} />}
      </BotPage>
    </BotAdminOnly>
  );
}

/** determined/, then learned/ where the caller may read what it learned. */
function Tree({ botId }: { botId: string }) {
  const learned = useLearnedRoot(botId);
  return (
    <InstructionsSkillsTab
      botId={botId}
      extraRoots={learned ? [learned] : []}
    />
  );
}
