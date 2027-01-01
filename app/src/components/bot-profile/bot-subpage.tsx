import { useQuery } from "@tanstack/react-query";
import type * as React from "react";
import { NoAccessState } from "@/components/layout/frame-state";
import { PageShell } from "@/components/layout/page-shell";
import { type AgentProfile, agentQueryOptions } from "@/lib/agents/queries";
import { useRedesign } from "@/lib/deployment/queries";
import { loadFailure } from "@/lib/load-failure";
import { refusedAccess } from "@/lib/no-access";
import type { BotTab } from "./bot-tabs";

/** Each tab's address, as `BotTabs` links to it. */
const TAB_LINK = {
  overview: "/bots/$agentId",
  proactivity: "/bots/$agentId/proactivity",
  settings: "/bots/$agentId/settings",
  instructions: "/bots/$agentId/instructions",
} as const satisfies Record<BotTab, string>;

/**
 * The frame of every `/bots/$agentId/<area>` page: back to the Bot by name, then the area.
 *
 * Back goes to the tab of the Bot's page the area was opened from (`PageShell`, `tabCameFrom`):
 * Apps opens from Settings and from Proactivity, Routines from Settings and from Overview. Opened
 * from anywhere else (a link, a conversation's card, a new window), it goes to the area's own tab,
 * `tab`: Settings, where the Bot's areas live (Proactivity 2, decision 10), unless said otherwise.
 *
 * One frame so each area page is only its own rows, and so a Bot the person cannot reach says so in
 * the same words everywhere.
 */
export function BotSubpage({
  agentId,
  tab = "settings",
  title,
  description,
  action,
  children,
}: {
  agentId: string;
  /** The tab of the Bot's page this area belongs to, where Back goes when not opened from a tab. */
  tab?: BotTab;
  title: string;
  description: string;
  /** The area's one primary verb, on the title's baseline. */
  action?: React.ReactNode;
  children: (agent: AgentProfile) => React.ReactNode;
}) {
  const agent = useQuery(agentQueryOptions(agentId));
  const redesign = useRedesign();
  // In the new design one the server refused this person is the frame's denied state, as `BotPage`.
  if (redesign && refusedAccess(agent.error))
    return <NoAccessState thing="bot" />;
  return (
    <PageShell
      action={action}
      backButton={{
        label: agent.data?.name ?? "Bot",
        linkProps: { params: { agentId }, to: TAB_LINK[tab] },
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
