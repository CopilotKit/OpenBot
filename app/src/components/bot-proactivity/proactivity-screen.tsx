import type * as React from "react";
import { useBot } from "@/components/bot-profile/use-bot-reads";
import { WHOLE_ROWS } from "@/components/layout/page-parts";
import { PageShell } from "@/components/layout/page-shell";
import type { AgentProfile } from "@/lib/agents/queries";
import { loadFailure } from "@/lib/load-failure";

/**
 * The frame of every screen a Bot's Proactivity tab opens (What it has learned, Reports to,
 * Schedule, Add focus, Add event): Back to Proactivity, then the screen. A Bot the person cannot
 * reach says so in the same words as its tabs.
 */
export function ProactivityScreen({
  agentId,
  title,
  description,
  children,
}: {
  agentId: string;
  title: string;
  description: string;
  children: (agent: AgentProfile) => React.ReactNode;
}) {
  const agent = useBot(agentId);
  return (
    <PageShell
      className={WHOLE_ROWS}
      backButton={{
        label: "Proactivity",
        linkProps: { params: { agentId }, to: "/bots/$agentId/proactivity" },
      }}
      description={description}
      title={title}
    >
      {agent.isPending ? null : agent.error ? (
        <p className="mt-6 text-destructive text-sm" role="alert">
          {loadFailure(
            agent.error,
            "Couldn't open this Bot. It may not be shared with you.",
          )}
        </p>
      ) : (
        children(agent.data)
      )}
    </PageShell>
  );
}
