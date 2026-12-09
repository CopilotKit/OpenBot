import { useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { PageRows } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { CoveredBot } from "@/lib/chief-of-staff/queries";
import { relativeTime } from "@/lib/relative-time";

/** Where what a covered Bot raises goes: to the Chief of Staff, or straight to the person. */
export type Route = "reports" | "direct";

const ROUTE_NAMES: Record<Route, string> = {
  reports: "Reports to Chief of Staff",
  direct: "Reaches me directly",
};

/** A route a newer server sends that this app doesn't know reads as the default, reporting. */
export const routeOf = (route: string): Route =>
  route === "direct" ? "direct" : "reports";

/**
 * Each Bot's look, by id, from the person's list of Bots: a Bot looks the same here as in the
 * sidebar. A Bot not in the list takes its id as the seed.
 */
export function useBotSeeds() {
  return useQuery({
    ...agentListQueryOptions(),
    select: (list) => new Map(list.map((bot) => [bot.id, bot.avatarSeed])),
  }).data;
}

/** Each Bot's name, by id, from the person's list of Bots: for a Bot the coverage list doesn't hold. */
export function useBotNames() {
  return useQuery({
    ...agentListQueryOptions(),
    select: (list) => new Map(list.map((bot) => [bot.id, bot.name])),
  }).data;
}

/**
 * One Bot the Chief of Staff can cover: its avatar and name, whether it already has proactivity on of
 * its own, whose it is and when the person last used it, then where what it raises goes and a switch.
 *
 * The route is only asked while the Bot is covered: a Bot switched off reports nowhere.
 *
 * While proactivity is off for the person (`off`, by their admin or by them), no Bot of theirs looks,
 * whatever its own setting says, so no row says it is on: the notice at the top of the page says why,
 * once.
 */
export function CoverageRow({
  bot,
  enabled,
  route,
  seed,
  disabled,
  off,
  onEnabled,
  onRoute,
}: {
  bot: CoveredBot;
  enabled: boolean;
  route: Route;
  seed: string;
  disabled: boolean;
  off: string | null;
  onEnabled: (enabled: boolean) => void;
  onRoute: (route: Route) => void;
}) {
  const whose = bot.owned ? "Yours" : "Shared with you";
  const used = bot.lastUsedAt
    ? `Used ${relativeTime(bot.lastUsedAt)}`
    : "Not used yet";
  return (
    <Item data-bot-id={bot.botId} data-slot="coverage-row" size="sm">
      <ItemMedia>
        <AbstractAvatar name={bot.name} seed={seed} size={28} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          <span className="truncate">{bot.name}</span>
          {bot.proactive && off === null ? (
            <Badge variant="success">Proactivity on</Badge>
          ) : null}
        </ItemTitle>
        <ItemDescription>
          {whose} · {used}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Select
          disabled={disabled || !enabled}
          onValueChange={(value) => {
            if (value === "reports" || value === "direct") onRoute(value);
          }}
          value={route}
        >
          <SelectTrigger aria-label={`Where ${bot.name} reports`} size="sm">
            <SelectValue>{ROUTE_NAMES[route]}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end" alignItemWithTrigger={false} sticky>
            {(["reports", "direct"] as const).map((choice) => (
              <SelectItem key={choice} value={choice}>
                {ROUTE_NAMES[choice]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Switch
          aria-label={`Cover ${bot.name}`}
          checked={enabled}
          disabled={disabled}
          onCheckedChange={onEnabled}
        />
      </ItemActions>
    </Item>
  );
}

/** The Bots, one row each, split by hairlines as every list on these screens is. */
export function CoverageRows({
  bots,
  disabled,
  off,
  pick,
  onEnabled,
  onRoute,
}: {
  bots: readonly CoveredBot[];
  disabled: (bot: CoveredBot) => boolean;
  /** Who turned proactivity off for the person, or null while it is on (`ProactivityOffNotice`). */
  off: string | null;
  /** The Bot as the row shows it: as saved, or with the person's change on top. */
  pick: (bot: CoveredBot) => { enabled: boolean; route: Route };
  onEnabled: (bot: CoveredBot, enabled: boolean) => void;
  onRoute: (bot: CoveredBot, route: Route) => void;
}) {
  const seeds = useBotSeeds();
  return (
    <PageRows>
      {bots.map((bot, index) => {
        const shown = pick(bot);
        return (
          <Fragment key={bot.botId}>
            {index > 0 ? <Separator /> : null}
            <CoverageRow
              bot={bot}
              disabled={disabled(bot)}
              enabled={shown.enabled}
              off={off}
              onEnabled={(next) => onEnabled(bot, next)}
              onRoute={(next) => onRoute(bot, next)}
              route={shown.route}
              seed={seeds?.get(bot.botId) || bot.botId}
            />
          </Fragment>
        );
      })}
    </PageRows>
  );
}

/** What the Chief of Staff section says under its title, before setup and after. */
export const NEW_BOTS_JOIN = "New Bots you start using join switched on.";
