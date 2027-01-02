import { Fragment } from "react";
import {
  MostActiveRows,
  PerDayChart,
  UsageFootnote,
  UsageTiles,
  useModelName,
} from "@/components/bot-admin/usage-parts";
import { UsageFigures } from "@/components/bot-settings/bot-usage";
import { IconChartBar } from "@/components/icons";
import { PageRows } from "@/components/layout/page-parts";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  botTiles,
  conversationsWords,
  count,
  organizationTiles,
  periodLabel,
  spendWords,
} from "@/lib/bot-usage/words";
import { useRedesign } from "@/lib/deployment/queries";
import { CardLabel } from "./admin-card-parts";
import type { BotUsageResult } from "./bot-usage-tool-results";
import { CardBotOrb } from "./card-bot";
import type { SettingsToolCallState } from "./registry";
import { openScreen } from "./screen-link";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `get_bot_usage`, drawn: one Bot's Activity as its tab shows it (the five stat cards, the
 * conversations per day and the people who used it most), or the organization's Bots together as
 * Bot Admin home shows them (the four stat cards and each Bot that ran), from the same pieces the
 * screens draw with (bot-admin/usage-parts.tsx). Stacked for the chat column: the tiles two by two,
 * the chart and the rows full width under them.
 *
 * Read only from the tool's output, so it is drawn the same live and from history after a reload.
 * Counts and names only: nothing anybody wrote is in the answer, so nothing of it is here.
 */

function BotPart({
  bot,
  days,
}: {
  bot: NonNullable<BotUsageResult["bot"]>;
  days: number;
}) {
  const modelName = useModelName();
  const redesign = useRedesign();
  // The new design draws it as the Bot's Usage page in Bot settings draws it.
  if (redesign)
    return (
      <div className="bot-settings" data-card-usage="">
        <div className="org-usage-top" data-slot="usage-top">
          <div>
            <strong>
              {count(bot.conversations.value)}{" "}
              <span>
                {bot.conversations.value === 1
                  ? "conversation"
                  : "conversations"}
              </span>
            </strong>
            <span>{periodLabel(days)}</span>
          </div>
        </div>
        <UsageFigures days={days} usage={bot} version={String(days)} />
      </div>
    );
  return (
    <>
      <div className="flex flex-col gap-3">
        <UsageTiles columns="two" tiles={botTiles(bot, days, modelName)} />
        <UsageFootnote unpricedRequests={bot.spend.unpricedRequests} />
      </div>
      <section data-section="Conversations per day">
        <CardLabel>Conversations per day</CardLabel>
        <PerDayChart days={days} perDay={bot.perDay} />
      </section>
      <section data-section="Most active">
        <CardLabel>Most active</CardLabel>
        {bot.mostActive.length > 0 ? (
          <PageRows className="mt-0">
            <MostActiveRows people={bot.mostActive} />
          </PageRows>
        ) : (
          <p className="text-muted-foreground text-sm">
            Nobody talked to it in these days.
          </p>
        )}
      </section>
    </>
  );
}

function OrganizationPart({
  organization,
  days,
}: {
  organization: NonNullable<BotUsageResult["organization"]>;
  days: number;
}) {
  const modelName = useModelName();
  const more = organization.bots.active - organization.byBot.length;
  return (
    <>
      <div className="flex flex-col gap-3">
        <UsageTiles
          columns="two"
          tiles={organizationTiles(organization, days, modelName)}
        />
        <UsageFootnote unpricedRequests={organization.spend.unpricedRequests} />
      </div>
      <section data-section="Bots">
        <CardLabel>Bots that ran</CardLabel>
        {organization.byBot.length > 0 ? (
          <PageRows className="mt-0">
            {organization.byBot.map((row, index) => (
              <Fragment key={row.botId}>
                {index > 0 ? <Separator /> : null}
                <Item className="flex-nowrap" data-bot={row.botId} size="sm">
                  <ItemMedia>
                    <CardBotOrb
                      bot={{ ...row, id: row.botId, name: row.name }}
                      size={28}
                    />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle>
                      <span className="min-w-0 truncate">{row.name}</span>
                    </ItemTitle>
                    <ItemDescription>
                      {conversationsWords(row.conversations)} ·{" "}
                      {count(row.people)}{" "}
                      {row.people === 1 ? "person" : "people"}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions className="shrink-0">
                    <span
                      className="font-medium text-sm tabular-nums"
                      data-spend
                    >
                      {spendWords(row.estimatedUsd, row.unpricedRequests)}
                    </span>
                  </ItemActions>
                </Item>
              </Fragment>
            ))}
          </PageRows>
        ) : (
          <p className="text-muted-foreground text-sm">
            No Bot ran in these days.
          </p>
        )}
        {more > 0 ? (
          <p className="mt-1.5 text-muted-foreground text-xs" data-more>
            {more === 1
              ? "1 more Bot ran. It's in the totals."
              : `${count(more)} more Bots ran. They're in the totals.`}
          </p>
        ) : null}
      </section>
    </>
  );
}

export function BotUsageCard({
  result,
  asked,
  state,
  message,
}: {
  result?: BotUsageResult;
  asked: Record<string, unknown>;
  state: SettingsToolCallState;
  message?: string;
}) {
  const action =
    result?.action ??
    (asked.action === "organization" ? "organization" : "bot");
  // "Activity, last 7 days": the tab's name and the period, under the Bot's name.
  const period = result
    ? `Activity, ${periodLabel(result.days).toLowerCase()}`
    : undefined;
  const title =
    action === "organization"
      ? "Every Bot"
      : (result?.bot?.name ?? "A Bot's activity");
  const [screen] = result?.screens ?? [];
  const bot = result?.bot;
  return (
    <SettingsReadCard
      bot={bot ? { ...bot, id: bot.botId, name: bot.name } : null}
      caption={period}
      icon={IconChartBar}
      reason={message}
      state={state}
      title={title}
      {...(screen
        ? { link: { to: screen.path, label: openScreen(screen.label) } }
        : {})}
    >
      {result ? (
        <div className="flex flex-col gap-4" data-bot-usage={result.action}>
          {result.bot ? (
            <BotPart bot={result.bot} days={result.days} />
          ) : result.organization ? (
            <OrganizationPart
              days={result.days}
              organization={result.organization}
            />
          ) : null}
        </div>
      ) : null}
    </SettingsReadCard>
  );
}
