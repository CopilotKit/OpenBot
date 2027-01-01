import { useQueries, useQuery } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";
import { Fragment } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconChartPie } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { SettingsLinkRow } from "@/components/settings/settings-link-row";
import { Separator } from "@/components/ui/separator";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { botSpendQueryOptions } from "@/lib/bot-spend/queries";
import { spendLine, spendStateOf } from "@/lib/bot-spend/words";
import { useRedesignAnswer } from "@/lib/deployment/queries";
import { loadFailure } from "@/lib/load-failure";

/** What the page says over its rows, as the design's hint says it (prototype 14303). */
export const MONTHLY_SPEND_SENTENCE =
  "Estimated costs in US dollars. Each monthly limit resets on the first day of the month, UTC.";

/**
 * ADMIN SETTINGS, MONTHLY SPEND, in the new design (the design's `limits`, prototype 14303): every
 * Bot in the organization with its estimated spend this calendar month against its limit
 * (`getBotSpendLimit`, the figure the Bot's Overview in Bot admin shows), "At limit" on a Bot that can
 * start nothing new until the month turns. A row opens the Bot's own page here (bot-spend-limit-page),
 * where an admin sets, changes or removes its limit.
 *
 * Only where Bot admin is offered (`useBotAdmin`): anywhere else the server answers 403
 * BOT_ADMIN_OFF, so the page says it isn't available without asking. The new design only: with it
 * off, each Bot's limit is on its own Overview in Bot admin, and this address goes to Admin.
 */
export function MonthlySpendPage() {
  const redesign = useRedesignAnswer();
  const offered = useBotAdmin();
  const bots = useQuery({
    ...agentListQueryOptions(false, "organization"),
    enabled: redesign === true && offered,
  });
  // Decided on the server's answer, never before it is in (`useRedesignAnswer`).
  if (redesign === undefined) return null;
  if (!redesign) return <Navigate replace to="/admin" />;
  if (!offered)
    return (
      <PageShell title="Monthly spend">
        <PageEmpty icon={IconChartPie} title="Not available here">
          Monthly spend limits aren't available here.
        </PageEmpty>
      </PageShell>
    );
  return (
    <PageShell description={MONTHLY_SPEND_SENTENCE} title="Monthly spend">
      {bots.isPending ? null : bots.error ? (
        <p className="org-danger text-sm" role="alert">
          {loadFailure(
            bots.error,
            "Couldn't load this organization's Bots. Try again in a moment.",
          )}
        </p>
      ) : bots.data.length === 0 ? (
        <PageEmpty icon={IconChartPie} title="No Bots yet">
          Each Bot's spend this month shows here once the organization has one.
        </PageEmpty>
      ) : (
        <SpendRows bots={bots.data} />
      )}
    </PageShell>
  );
}

function SpendRows({ bots }: { bots: readonly AgentProfile[] }) {
  const spends = useQueries({
    queries: bots.map((bot) => botSpendQueryOptions(bot.id)),
  });
  return (
    <PageSection title="This month">
      <PageRows>
        {bots.map((bot, index) => {
          const spend = spends[index];
          const state = spend?.data ? spendStateOf(spend.data.state) : null;
          const said = spend?.data
            ? spend.data.monthlyLimitUsd === null
              ? `${spendLine(spend.data.spentUsd, null)} · No limit`
              : spendLine(spend.data.spentUsd, spend.data.monthlyLimitUsd)
            : spend?.error
              ? "Couldn't load its spend."
              : null;
          return (
            <Fragment key={bot.id}>
              {index > 0 ? <Separator /> : null}
              <SettingsLinkRow
                {...(said ? { description: said } : {})}
                link={{ to: "/admin/spend/$botId", params: { botId: bot.id } }}
                media={
                  <BotOrb
                    finish={bot.finish ?? null}
                    name={bot.name}
                    seed={bot.avatarSeed}
                    size={24}
                  />
                }
                title={bot.name}
                {...(state === "reached"
                  ? {
                      value: (
                        <span className="org-pill" data-spend-state="reached">
                          At limit
                        </span>
                      ),
                    }
                  : {})}
              />
            </Fragment>
          );
        })}
      </PageRows>
    </PageSection>
  );
}
