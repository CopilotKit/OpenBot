import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { IconChevronRight, IconRadar } from "@/components/icons";
import { PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  botChecks,
  isProactive,
  scheduleLine,
} from "@/lib/bot-proactivity/queries";
import { proactiveSettingsQueryOptions } from "@/lib/proactive";

/**
 * Where proactive checks went: Routines is what does work, Proactivity is what tells you, so a Bot's
 * checks live on its Proactivity tab and Routines keeps a row pointing there.
 *
 * On a Bot's Routines page, one row to that Bot's tab, whether or not it is proactive, since the tab
 * is where it is turned on. On Routines, one row for each Bot that has proactive checks.
 */
export function ProactivityPointer({ agentId }: { agentId?: string }) {
  const settings = useQuery(proactiveSettingsQueryOptions());
  const bots = useQuery({
    ...agentListQueryOptions(),
    enabled: agentId === undefined,
  });
  if (settings.isPending || settings.error) return null;
  const botIds = agentId
    ? [agentId]
    : [...new Set(settings.data.map((setting) => setting.botId))];
  if (botIds.length === 0) return null;
  return (
    <PageRows>
      {botIds.map((botId, index) => {
        const checks = botChecks(settings.data, botId);
        const name = agentId
          ? null
          : (bots.data?.find((bot) => bot.id === botId)?.name ?? "A Bot");
        return (
          <Fragment key={botId}>
            {index > 0 ? <Separator /> : null}
            <Item
              data-slot="proactivity-pointer"
              render={
                <Link
                  params={{ agentId: botId }}
                  to="/bots/$agentId/proactivity"
                />
              }
              size="sm"
            >
              <ItemMedia variant="icon">
                <IconRadar />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {name ? `${name}'s proactivity` : "Proactivity"}
                </ItemTitle>
                <ItemDescription>
                  {checks.length === 0
                    ? "To have it tell you when something needs you, turn it on from its Proactivity tab."
                    : isProactive(checks)
                      ? `Proactive. ${scheduleLine(checks)}. Its checks are on its Proactivity tab.`
                      : "Off. Its checks are on its Proactivity tab."}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          </Fragment>
        );
      })}
    </PageRows>
  );
}
