import { useQuery } from "@tanstack/react-query";
import type * as React from "react";
import { PageShell } from "@/components/layout/page-shell";
import { type AgentProfile, agentQueryOptions } from "@/lib/agents/queries";
import { keepCameFrom } from "@/lib/came-from";
import { loadFailure } from "@/lib/load-failure";

/**
 * The frame of every `/bots/$agentId/<area>` page: back to the Bot by name, then the area.
 *
 * One frame so each area page is only its own rows, and so a Bot the person cannot reach says so in
 * the same words everywhere.
 */
export function BotSubpage({
  agentId,
  title,
  description,
  action,
  children,
}: {
  agentId: string;
  title: string;
  description: string;
  /** The area's one primary verb, on the title's baseline. */
  action?: React.ReactNode;
  children: (agent: AgentProfile) => React.ReactNode;
}) {
  const agent = useQuery(agentQueryOptions(agentId));
  return (
    <PageShell
      action={action}
      backButton={{
        label: agent.data?.name ?? "Bot",
        // Up to the Bot's page with the way back it was given, so its own Back still has it.
        linkProps: {
          params: { agentId },
          state: keepCameFrom,
          to: "/bots/$agentId",
        },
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
