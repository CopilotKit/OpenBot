import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  attentionSummary,
  noticePath,
  waitingOnYou,
} from "@/components/bot-profile/attention";
import { SectionPanel } from "@/components/layout/section-panel";
import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { botAttentionQueryOptions } from "@/lib/bot-lifecycle/queries";

/**
 * Home's panel, beside the strip while home (the new conversation's page) is open, as the orb at
 * the strip's top opens it.
 *
 * It lists the Bots waiting on the person: each Bot with a question, an approval, a stalled hand-off
 * or a task stopped until the person acts (`waitingOnYou`, the count on the Bots badge), most
 * waiting first, opening where its notification would (`noticePath`). Each row is drawn as the Bots
 * panel draws a Bot that waits on the person: its orb's bold rim and its name in bold.
 */
export function HomePanel({ hidden = false }: { hidden?: boolean }) {
  const attention = useQuery(botAttentionQueryOptions());
  /*
   * Each orb's look, from the roster when it is already here (home's own box reads it for `@`), never
   * fetched for it: the panel mounts as home opens, which is also where leaving an organization lands,
   * and a fetch then went to the organization just left. A Bot the roster hasn't got is drawn from its
   * name.
   */
  const roster = useQuery({ ...agentListQueryOptions(), enabled: false });
  const seedOf = (botId: string) =>
    roster.data?.find((bot) => bot.id === botId)?.avatarSeed;
  const waiting = (attention.data ?? [])
    .map((bot) => ({ bot, count: waitingOnYou(bot) }))
    .filter(({ count }) => count > 0)
    .sort((one, other) => other.count - one.count);

  return (
    <SectionPanel
      className="group-data-[collapsible=icon]:hidden"
      hidden={hidden}
      title="Home"
    >
      <SidebarContent className="scroll-fade-b px-2 pb-2">
        <SidebarMenu>
          <SidebarGroup className="gap-px pt-0">
            <SidebarGroupLabel className="px-2.5">Needs you</SidebarGroupLabel>
            {attention.isPending ? (
              <p
                className="px-2.5 py-1.5 text-muted-foreground text-xs"
                role="status"
              >
                Loading…
              </p>
            ) : !attention.data ? (
              // Said where it is, not raised as an alert: the page beside it may have one of its own.
              <p className="px-2.5 py-1.5 text-muted-foreground text-xs">
                Couldn't load what your Bots are waiting on. Try again in a
                moment.
              </p>
            ) : waiting.length === 0 ? (
              <p className="px-2.5 py-1.5 text-muted-foreground text-xs">
                Nothing needs you right now.
              </p>
            ) : (
              waiting.map(({ bot, count }) => {
                const summary = attentionSummary(bot);
                return (
                  <SidebarMenuItem key={bot.botId}>
                    {/*
                     * A plain link, as the Bots panel's rows are: the sidebar's menu button sizes every
                     * picture inside it to an icon's 16px, which drew each orb's picture small in the
                     * top left corner of its 24px rim.
                     */}
                    <Link
                      aria-label={`${bot.name}: ${summary}`}
                      className="flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm outline-hidden ring-sidebar-ring transition-colors hover:bg-foreground/5 focus-visible:ring-2"
                      title={summary}
                      to={noticePath(bot)}
                    >
                      <BotOrb
                        name={bot.name}
                        seed={seedOf(bot.botId) ?? bot.name}
                        size={24}
                        state="waiting"
                      />
                      <span className="min-w-0 flex-1 truncate font-semibold">
                        {bot.name}
                      </span>
                      <span className="text-muted-foreground text-xs tabular-nums">
                        {count}
                      </span>
                    </Link>
                  </SidebarMenuItem>
                );
              })
            )}
          </SidebarGroup>
        </SidebarMenu>
      </SidebarContent>
    </SectionPanel>
  );
}
