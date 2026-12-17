import { createFileRoute } from "@tanstack/react-router";
import { BotAdminOnly } from "@/components/bot-admin/bot-admin-only";
import { InstructionsSkillsTab } from "@/components/bot-admin/instructions-skills/tab";
import { BotPage } from "@/components/bot-profile/bot-tabs";
import { searchTextEntry } from "@/lib/search-text";

/**
 * A Bot's Instructions & skills (Bot Admin): its INSTRUCTIONS.md and the skills Bot admins wrote, as a
 * tree beside the open file. Only where the server offers Bot Admin (`useBotAdmin`); anywhere else the
 * address leads to the Bot's page.
 *
 * `?file=` is the open file's path in the tree ("determined/INSTRUCTIONS.md").
 */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/instructions")(
  {
    component: BotInstructionsPage,
    validateSearch: (search: Record<string, unknown>): { file?: string } => ({
      ...searchTextEntry("file", search.file),
    }),
  },
);

function BotInstructionsPage() {
  const { agentId } = Route.useParams();
  return (
    <BotAdminOnly agentId={agentId}>
      <BotPage agentId={agentId} tab="instructions" width="wide">
        {() => <InstructionsSkillsTab botId={agentId} />}
      </BotPage>
    </BotAdminOnly>
  );
}
