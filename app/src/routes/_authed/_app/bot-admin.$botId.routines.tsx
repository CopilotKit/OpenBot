import { createFileRoute } from "@tanstack/react-router";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { PageSection } from "@/components/layout/page-shell";
import { NewRoutineButton } from "@/components/routines/new-routine-button";
import { RoutinesList } from "@/components/routines/routines-list";

/**
 * A Bot's Routines & triggers tab in Bot Admin: the work it starts by itself (its Routines page),
 * then what it watches and tells you about (its Proactivity tab), which is what starts it on its
 * own today. Triggers of their own come with the routines and triggers editor.
 */
export const Route = createFileRoute("/_authed/_app/bot-admin/$botId/routines")(
  {
    component: RoutinesTab,
  },
);

function RoutinesTab() {
  const { botId } = Route.useParams();
  return (
    <BotAdminBotPage botId={botId} tab="routines">
      {(agent) => (
        <>
          <PageSection
            action={<NewRoutineButton agentId={agent.id} />}
            description="Work this Bot does on its own, on a schedule or toward a goal."
            title="Routines"
          >
            <RoutinesList agentId={agent.id} />
          </PageSection>
          <PageSection
            description="It watches the apps you connected and tells you when something needs you."
            title="Proactivity"
          >
            <ProactivityTab agent={agent} />
          </PageSection>
        </>
      )}
    </BotAdminBotPage>
  );
}
