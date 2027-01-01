import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { useBotLooking } from "@/components/bot-proactivity/use-bot-looking";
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
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import {
  type BotLooking,
  OFF_FOR_ALL_LABEL,
  PAUSED_LABEL,
} from "@/lib/bot-proactivity/looking";
import { botChecks, scheduleLine } from "@/lib/bot-proactivity/queries";
import type { ScheduleWords } from "@/lib/inbox/design-words";
import { useCoordinatorWords } from "@/lib/inbox/design-words";
import { OFF_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { proactiveSettingsQueryOptions } from "@/lib/proactive";

/**
 * Where proactive checks went: Routines is what does work, Proactivity is what tells you, so a Bot's
 * checks live on its Proactivity tab and Routines keeps a row pointing there.
 *
 * On a Bot's Routines page, one row to that Bot's tab, whether or not it is proactive, since the tab
 * is where it is turned on. On Routines, one row for each Bot that has proactive checks, less the
 * coordinator's in the new design, which no list shows (lib/chief-of-staff/coordinator.ts).
 */
export function ProactivityPointer({ agentId }: { agentId?: string }) {
  const settings = useQuery(proactiveSettingsQueryOptions());
  const bots = useQuery({
    ...agentListQueryOptions(),
    enabled: agentId === undefined,
  });
  // Every Bot's rows are a list of Bots: the one rule drops the coordinator's in the new design.
  const listed = useListedBot();
  if (settings.isPending || settings.error) return null;
  if (agentId === undefined && !listed.ready) return null;
  const botIds = agentId
    ? [agentId]
    : [...new Set(settings.data.map((setting) => setting.botId))].filter(
        listed.shows,
      );
  if (botIds.length === 0) return null;
  return (
    <PageRows>
      {botIds.map((botId, index) => (
        <Fragment key={botId}>
          {index > 0 ? <Separator /> : null}
          <PointerRow
            botId={botId}
            hasChecks={botChecks(settings.data, botId).length > 0}
            name={
              agentId
                ? null
                : (bots.data?.find((bot) => bot.id === botId)?.name ?? "A Bot")
            }
          />
        </Fragment>
      ))}
    </PageRows>
  );
}

/** One Bot's row: whether it looks now, from the one answer its tab says too (`useBotLooking`). */
function PointerRow({
  botId,
  hasChecks,
  name,
}: {
  botId: string;
  hasChecks: boolean;
  name: string | null;
}) {
  const looking = useBotLooking(botId);
  const words = useCoordinatorWords();
  return (
    <Item
      data-row="proactivity-pointer"
      render={
        <Link params={{ agentId: botId }} to="/bots/$agentId/proactivity" />
      }
      size="sm"
    >
      <ItemMedia variant="icon">
        <IconRadar />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{name ? `${name}'s proactivity` : "Proactivity"}</ItemTitle>
        <ItemDescription data-looking={looking?.state}>
          {hasChecks
            ? looking
              ? pointerLine(looking, words)
              : ""
            : "To have it tell you when something needs you, turn it on from its Proactivity tab."}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

const ON_ITS_TAB = "Its checks are on its Proactivity tab.";

function pointerLine(looking: BotLooking, words: ScheduleWords): string {
  switch (looking.state) {
    case "off":
      return `Off. ${ON_ITS_TAB}`;
    case "off-for-all":
      return `${OFF_FOR_ALL_LABEL[looking.by]}. ${ON_ITS_TAB}`;
    case "paused":
      return `${PAUSED_LABEL}. Turn it back on from its Proactivity tab.`;
    case "read-only":
      return `${OFF_WHILE_READ_ONLY}. ${ON_ITS_TAB}`;
    case "on":
      return `Proactive. ${scheduleLine(looking.checks, words)}. ${ON_ITS_TAB}`;
  }
}
