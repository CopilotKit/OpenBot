import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { FrameState, NoAccessState } from "@/components/layout/frame-state";
import { PageShell } from "@/components/layout/page-shell";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { AgentProfile } from "@/lib/agents/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { ClientError } from "@/lib/client";
import { useRedesign } from "@/lib/deployment/queries";
import { loadFailure } from "@/lib/load-failure";
import { refusedAccess } from "@/lib/no-access";
import { useBot } from "./use-bot-reads";

/**
 * The tabs of a Bot's page. Instructions & skills is Bot Admin's, drawn only where the server offers
 * Bot Admin (`useBotAdmin`); everywhere else the page keeps its three tabs.
 */
export type BotTab = "overview" | "proactivity" | "settings" | "instructions";

/**
 * A Bot's page has three tabs: Overview (what it is doing for you), Proactivity (everything about
 * how it watches and tells you) and Settings (the things it has). Each tab is a page of its own,
 * with an address, drawn as the Bots and Apps pages draw theirs (`BotsNavigation`): a tab that is
 * a link, so it opens in a new window too and Back returns to the tab it came from.
 *
 * Proactivity is a tab because a person looks for it on the Bot, as Notion's agents keep their
 * triggers in the agent's own settings and Duet keeps what it watches beside the agent. It was a
 * row under the Bot's settings, three clicks in, and people didn't find it (Atai, Tyler, Dec 2026).
 */
export function BotTabs({ agentId, tab }: { agentId: string; tab: BotTab }) {
  const botAdmin = useBotAdmin();
  const current = (here: BotTab) => (tab === here ? "page" : undefined);
  return (
    <nav aria-label="Bot pages" className="flex items-center gap-2">
      <Tabs value={tab}>
        <TabsList variant="line">
          <TabsTrigger
            nativeButton={false}
            render={
              <Link
                activeOptions={{ exact: true }}
                aria-current={current("overview")}
                params={{ agentId }}
                to="/bots/$agentId"
              />
            }
            value="overview"
          >
            Overview
          </TabsTrigger>
          <TabsTrigger
            nativeButton={false}
            render={
              <Link
                aria-current={current("proactivity")}
                params={{ agentId }}
                to="/bots/$agentId/proactivity"
              />
            }
            value="proactivity"
          >
            Proactivity
          </TabsTrigger>
          <TabsTrigger
            nativeButton={false}
            render={
              <Link
                aria-current={current("settings")}
                params={{ agentId }}
                to="/bots/$agentId/settings"
              />
            }
            value="settings"
          >
            Settings
          </TabsTrigger>
          {botAdmin ? (
            <TabsTrigger
              nativeButton={false}
              render={
                <Link
                  aria-current={current("instructions")}
                  params={{ agentId }}
                  to="/bots/$agentId/instructions"
                />
              }
              value="instructions"
            >
              Instructions & skills
            </TabsTrigger>
          ) : null}
        </TabsList>
      </Tabs>
    </nav>
  );
}

/**
 * The frame of each tab: the Bot's name as the title, the tabs under it, then the tab's own
 * content. A Bot the person cannot reach says so in the same words on every tab.
 */
export function BotPage({
  agentId,
  tab,
  width,
  children,
}: {
  agentId: string;
  tab: BotTab;
  /**
   * Only Instructions & skills sets it (`wide`): a file tree beside the open file, as an editor
   * beside its files is drawn, doesn't fit the prose column. Every other tab keeps the default.
   */
  width?: "wide";
  children: (agent: AgentProfile) => React.ReactNode;
}) {
  // Not read again once the Bot is deleted from this page, on its way back to Bots.
  const agent = useBot(agentId);
  const redesign = useRedesign();
  // In the new design a Bot that isn't there (deleted, or never shared) is the frame's unavailable
  // state, in place of the page: no tabs for a Bot that can't be opened.
  if (
    redesign &&
    agent.error instanceof ClientError &&
    agent.error.status === 404
  )
    return (
      <FrameState
        said="It may have been deleted, or it isn't shared with you."
        state="unavailable"
        title="This Bot isn't available"
      />
    );
  // One the server refused this person is the frame's denied state: nothing of the Bot is drawn.
  if (redesign && refusedAccess(agent.error))
    return <NoAccessState thing="bot" />;
  return (
    // No description: the Bot's own role, under its orb on Overview, says what this page is about.
    <PageShell title={agent.data?.name ?? "Bot"} {...(width ? { width } : {})}>
      <BotTabs agentId={agentId} tab={tab} />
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
