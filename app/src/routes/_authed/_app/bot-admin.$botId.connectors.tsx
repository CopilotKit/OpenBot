import { createFileRoute } from "@tanstack/react-router";
import { BotApprovalRules } from "@/components/approvals/bot-rules";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { AppsSections } from "@/components/bot-profile/access";
import { PageSection } from "@/components/layout/page-shell";

/**
 * A Bot's Connectors tab in Bot Admin: the apps it can use, as its Apps page draws them, then when
 * it stops and asks first, as its Approvals page does. The prototype keeps both on this tab.
 */
export const Route = createFileRoute(
  "/_authed/_app/bot-admin/$botId/connectors",
)({
  component: ConnectorsTab,
});

function ConnectorsTab() {
  const { botId } = Route.useParams();
  return (
    <BotAdminBotPage botId={botId} tab="connectors">
      {(agent) => (
        <>
          <AppsSections agent={agent} />
          <PageSection
            description="Choose which actions this Bot can take without asking first."
            title="Approvals"
          >
            <BotApprovalRules agentId={agent.id} />
          </PageSection>
        </>
      )}
    </BotAdminBotPage>
  );
}
