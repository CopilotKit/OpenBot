import { BotApprovalRules } from "@/components/approvals/bot-rules";
import { AppsSections, SkillsSections } from "@/components/bot-profile/access";
import { BotActivitySections } from "@/components/bot-profile/activity";
import { SharingSections } from "@/components/bot-profile/sharing";
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { ConnectorsTab } from "@/components/bot-connectors/connectors-tab";
import { PageSection } from "@/components/layout/page-shell";
import { NewRoutineButton } from "@/components/routines/new-routine-button";
import type { AgentProfile } from "@/lib/agents/queries";
import type { UsageDays } from "@/lib/bot-usage/queries";
import { BotActivity } from "./bot-activity";
import { InstructionsSkillsTab } from "./instructions-skills/tab";
import { useLearnedRoot } from "./learned-tree";
import { BotRoutinesAndTriggers } from "./routines-and-triggers";
import { BotAdminSharingSection } from "./sharing/bot-admin-sharing-section";

/*
 * What each tab of a Bot in Bot Admin draws, one component a tab, so its route and the layout test
 * mount the same thing. Each tab is the slice that built it (Instructions & skills, Routines &
 * triggers, Connectors, Sharing, Activity), then what the Bot's own page had for the person, which
 * now opens here: a Bot's administrators are sent to these tabs from its old pages, so nothing those
 * pages had is left behind.
 */

/**
 * Instructions & skills: the file tree of determined/ (INSTRUCTIONS.md and the skills Bot admins
 * wrote) with learned/ under it where the caller may read it, then the person's own skills on it.
 */
export function BotAdminSkillsTab({ agent }: { agent: AgentProfile }) {
  const learned = useLearnedRoot(agent.id);
  return (
    <>
      <InstructionsSkillsTab
        botId={agent.id}
        extraRoots={learned ? [learned] : []}
      />
      <SkillsSections agent={agent} />
    </>
  );
}

/**
 * Routines & triggers: everything that starts the Bot on its own, whoever set it up, with drafting
 * and Test; then what it watches and tells the person about (its proactivity settings).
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
        description="It watches the apps you connected and tells you when something needs you."
        title="Proactivity"
      >
        <ProactivityTab agent={agent} />
      </PageSection>
    </>
  );
}

/**
 * Connectors: each app the Bot uses with a level per action, the apps people asked for, and its
 * private computer; then the person's own apps on it and their approval rules, which still hold
 * where an action is Allowed ("Allowed never loosens your own approval settings").
 */
export function BotAdminConnectorsTab({
  agent,
  open,
}: {
  agent: AgentProfile;
  open?: string;
}) {
  return (
    <>
      <ConnectorsTab agent={agent} open={open} />
      <AppsSections agent={agent} />
      <PageSection
        description="Choose which actions this Bot can take without asking first."
        title="Approvals"
      >
        <BotApprovalRules agentId={agent.id} />
      </PageSection>
    </>
  );
}

/**
 * Sharing: who can use it, as User or Bot admin, and where it is published; then whether its
 * conversations and what it learns are shared, each person's and team's sharing, and the
 * conversations shared with the caller.
 */
export function BotAdminSharingTab({ agent }: { agent: AgentProfile }) {
  return (
    <>
      <SharingSections agent={agent} />
      <BotAdminSharingSection agent={agent} />
    </>
  );
}

/**
 * Activity: how it was used, its audit log for the organization's admins and a run's trace in
 * place; then what it is doing for the person, has lined up and has finished.
 */
export function BotAdminActivityTab({
  agent,
  days,
  onDaysChange,
  trace,
  onTraceChange,
}: {
  agent: AgentProfile;
  days?: UsageDays;
  onDaysChange?: (days: UsageDays) => void;
  trace?: string | null;
  onTraceChange?: (runId: string | null) => void;
}) {
  return (
    <>
      <BotActivity
        botId={agent.id}
        days={days}
        onDaysChange={onDaysChange}
        onTraceChange={onTraceChange}
        trace={trace}
      />
      {trace ? null : (
        <BotActivitySections agentId={agent.id} emptyTitle="Tasks and runs" />
      )}
    </>
  );
}
