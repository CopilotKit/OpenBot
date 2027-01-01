import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { useBot } from "@/components/bot-profile/use-bot-reads";
import { NoAccessState } from "@/components/layout/frame-state";
import { PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { AgentProfile } from "@/lib/agents/queries";
import { SHARED_BOT_LINE } from "@/lib/app-access/restriction";
import { seesActivity } from "@/lib/bot-admin/access";
import { botAdminSummaryQueryOptions } from "@/lib/bot-admin/queries";
import { useRedesign } from "@/lib/deployment/queries";
import { loadFailure } from "@/lib/load-failure";
import { refusedAccess } from "@/lib/no-access";

/**
 * The six tabs of a Bot in Bot Admin, each a page with an address of its own, as the prototype
 * draws them: deep links open a tab, and Back returns to the one before.
 */
export const BOT_ADMIN_TABS = [
  { id: "overview", label: "Overview", to: "/bot-admin/$botId" },
  {
    id: "skills",
    label: "Instructions & skills",
    to: "/bot-admin/$botId/skills",
  },
  {
    id: "routines",
    label: "Routines & triggers",
    to: "/bot-admin/$botId/routines",
  },
  { id: "connectors", label: "Connectors", to: "/bot-admin/$botId/connectors" },
  { id: "sharing", label: "Sharing", to: "/bot-admin/$botId/sharing" },
  { id: "activity", label: "Activity", to: "/bot-admin/$botId/activity" },
] as const;

export type BotAdminTab = (typeof BOT_ADMIN_TABS)[number]["id"];

/**
 * A Bot in Bot Admin: its orb, name, what it does and whose it is, Open chat and a close that goes
 * back to Bot Admin home, then its tabs, then the tab. A Bot the person can't reach says so in the
 * same words on every tab.
 */
export function BotAdminBotPage({
  botId,
  tab,
  width,
  children,
}: {
  botId: string;
  tab: BotAdminTab;
  /** Wide for a tab that sets two panes side by side (Instructions & skills). */
  width?: "wide";
  children: (agent: AgentProfile) => React.ReactNode;
}) {
  const agent = useBot(botId);
  const bot = agent.data;
  const redesign = useRedesign();
  // The design: hide the management surface on denied access. The frame's denied state instead.
  if (redesign && refusedAccess(agent.error))
    return <NoAccessState thing="bot" />;
  return (
    <PageShell
      width={width}
      action={
        bot ? (
          <Button
            render={(props) => (
              <Link {...props} search={{ agent: bot.id }} to="/channel/new" />
            )}
            size="lg"
          >
            Open chat
          </Button>
        ) : null
      }
      // Its one way out, as the prototype draws it: the X, never a Back as well.
      close={{
        label: "Close this Bot and go back to Bot admin",
        linkProps: { to: "/bot-admin" },
        title: "Back to Bot admin",
      }}
      description={bot ? <BotLines agent={bot} /> : undefined}
      media={
        bot ? (
          <AbstractAvatar
            finish={bot.finish}
            name={bot.name}
            seed={bot.avatarSeed}
            size={48}
          />
        ) : undefined
      }
      title={bot?.name ?? "Bot"}
    >
      <BotAdminTabs
        activity={bot ? seesActivity(bot) : true}
        botId={botId}
        tab={tab}
      />
      {agent.isPending ? null : agent.error ? (
        <p className="text-destructive text-sm" role="alert">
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

/** What the Bot does, and whose it is, under its name. */
function BotLines({ agent }: { agent: AgentProfile }) {
  const owner = useOwnerLine(agent);
  return (
    <span className="flex flex-col gap-1">
      {agent.roleDescription ? (
        <span className="line-clamp-3">{agent.roleDescription}</span>
      ) : null}
      {owner ? (
        <span className="text-muted-foreground text-xs" data-testid="bot-owner">
          {owner}
        </span>
      ) : null}
    </span>
  );
}

/**
 * Whose the Bot is: yours, the person the summary names as its owner, or nobody's, for one OpenBot
 * made for everyone in the organization. Nothing until it is known.
 */
function useOwnerLine(agent: AgentProfile): string | undefined {
  const summary = useQuery(botAdminSummaryQueryOptions(30));
  if (agent.mine) return "Owned by you";
  if (agent.ownerless) return `${SHARED_BOT_LINE}.`;
  const name =
    agent.owner?.name ??
    summary.data?.bots
      .find((bot) => bot.botId === agent.id)
      ?.participants.find((participant) => participant.role === "owner")?.name;
  return name ? `Owned by ${name}` : undefined;
}

/**
 * The tabs, drawn as the Bot page's: each a link, so it opens in a new window too. Activity only for
 * the Bot's owner, its Bot admins and the organization's admins (`seesActivity`).
 */
function BotAdminTabs({
  botId,
  tab,
  activity,
}: {
  botId: string;
  tab: BotAdminTab;
  activity: boolean;
}) {
  return (
    <nav aria-label="Bot pages" className="-mx-1 overflow-x-auto px-1">
      <Tabs value={tab}>
        <TabsList variant="line">
          {BOT_ADMIN_TABS.filter(
            (one) => one.id !== "activity" || activity,
          ).map((one) => (
            <TabsTrigger
              key={one.id}
              nativeButton={false}
              render={
                <Link
                  activeOptions={{ exact: true }}
                  aria-current={tab === one.id ? "page" : undefined}
                  params={{ botId }}
                  to={one.to}
                />
              }
              value={one.id}
            >
              {one.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </nav>
  );
}
