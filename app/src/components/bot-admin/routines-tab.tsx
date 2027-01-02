import { BotProactivity } from "@/components/bot-proactivity/bot-proactivity";
import { PageSection } from "@/components/layout/page-shell";
import { NewRoutineButton } from "@/components/routines/new-routine-button";
import type { AgentProfile } from "@/lib/agents/queries";
import { BotRoutinesAndTriggers } from "./routines-and-triggers";

/**
 * Routines & triggers, a Bot's tab in Bot Admin: everything that starts the Bot on its own, whoever
 * set it up, with drafting and Test; then what it watches and tells the person about (its
 * proactivity settings).
 *
 * In a file of its own, not with the other tabs (tabs.tsx): the proactivity controls are on two
 * screens, the Bot's Proactivity tab and this one, each for different people (the Proactivity tab
 * sends whoever sets the Bot up here). Only this tab's route may reach them
 * (app/tests/proactivity-settings-one-screen.test.ts). In the new design both open the side panel's
 * Proactivity instead (`BotProactivity`).
 */
export function BotAdminRoutinesTab({ agent }: { agent: AgentProfile }) {
  return (
    <>
      <PageSection
        action={<NewRoutineButton agentId={agent.id} />}
        description="Everything that starts this Bot on its own, whoever set it up."
        title="Routines & triggers"
      >
        <div className="mt-2 flex flex-col gap-4">
          <BotRoutinesAndTriggers botId={agent.id} />
        </div>
      </PageSection>
      <PageSection
        description="It watches activity from your connected accounts and tells you when something needs you."
        title="Proactivity"
      >
        <BotProactivity agent={agent} />
      </PageSection>
    </>
  );
}
