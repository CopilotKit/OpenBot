import { createFileRoute } from "@tanstack/react-router";
import { BotApprovalRules } from "@/components/approvals/bot-rules";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { canEditBot } from "@/lib/bot-admin/can-edit";
import { openInBotAdmin } from "@/lib/bot-admin/redirect";
import { toBotSettings } from "./-bot-settings-address";

/** This Bot's Approvals: the rules for when it stops and asks you, in both editions. */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/approvals")({
  beforeLoad: async ({ context, params }) => {
    await openInBotAdmin(
      context.queryClient,
      params.agentId,
      "/bot-admin/$botId/connectors",
    );
    await toBotSettings(context.queryClient, params.agentId, "/approvals");
  },
  component: ApprovalsPage,
});

function ApprovalsPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description="Choose which actions this Bot can take without your approval."
      title="Approvals"
    >
      {(agent) => (
        <BotApprovalRules agentId={agent.id} mayChangeBot={canEditBot(agent)} />
      )}
    </BotSubpage>
  );
}
