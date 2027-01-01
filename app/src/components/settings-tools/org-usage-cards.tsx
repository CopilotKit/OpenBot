import {
  IconChartBar,
  IconCreditCard,
  IconExternalLink,
} from "@/components/icons";
import {
  ESTIMATE_NOTE,
  PriceBreakdown,
} from "@/components/org-pages/bill-estimate-page";
import {
  BotRunRow,
  DELETED_BOT,
  RunDays,
  RunsTotal,
} from "@/components/org-pages/run-usage-page";
import { PRICING_URL, SEE_PRICING } from "@/lib/plan/words";
import { CardLabel } from "./admin-card-parts";
import { type CardBot, CardBotOrb, useBotColour } from "./card-bot";
import type {
  PlanPriceResult,
  RunUsageBotRow,
  RunUsageResult,
} from "./org-usage-tool-results";
import type { SettingsToolCallState } from "./registry";
import { openScreen } from "./screen-link";
import { SettingsReadCard } from "./settings-read-card";

/*
 * get_run_usage's and get_plan_price's cards: the Usage page's runs and the Estimate your bill
 * page's breakdown, drawn from the pages' own parts (org-pages/), so a card reads as the page
 * itself. Stacked for the chat column. Read only from the tool's output, so each is drawn the same
 * live and from history after a reload.
 */

/** One Bot's runs: the page's row, its orb in the Bot's saved colour, or neutral, never its id's. */
function CardRunRow({ row, total }: { row: RunUsageBotRow; total: number }) {
  const bot: CardBot = {
    id: row.botId,
    name: row.name ?? DELETED_BOT,
    ...(row.avatarSeed ? { avatarSeed: row.avatarSeed } : {}),
    ...(row.finish !== undefined ? { finish: row.finish } : {}),
  };
  const colour = useBotColour(bot);
  return (
    <BotRunRow
      botId={row.botId}
      count={row.runs}
      finish={colour?.finish ?? null}
      name={bot.name}
      orb={<CardBotOrb bot={bot} size={22} />}
      seed={colour?.seed ?? null}
      total={total}
    />
  );
}

export function RunUsageCard({
  result,
  asked,
  state,
  message,
}: {
  result?: RunUsageResult;
  asked: Record<string, unknown>;
  state: SettingsToolCallState;
  message?: string;
}) {
  const action =
    result?.action ??
    (asked.action === "organization" ? "organization" : "mine");
  const [screen] = result?.screens ?? [];
  return (
    <SettingsReadCard
      // The page's name: the days are under the total, as on the page.
      caption={result ? "Usage" : undefined}
      icon={IconChartBar}
      reason={message}
      state={state}
      title={action === "organization" ? "Everyone's runs" : "Your runs"}
      {...(screen
        ? { link: { to: screen.path, label: openScreen(screen.label) } }
        : {})}
    >
      {result ? (
        <div
          className="flex flex-col"
          data-asked-for={result.askedFor ?? undefined}
          data-org-card=""
          data-run-usage={result.action}
        >
          {result.askedFor && result.notes[0] ? (
            // Asked for everybody's and shown their own, as the page does: said, so it's never mistaken.
            <p className="mb-3 text-muted-foreground text-xs" data-note="">
              {result.notes[0]}
            </p>
          ) : null}
          <RunsTotal days={result.days} total={result.total} />
          <RunDays perDay={result.perDay} />
          <section data-section="Runs by Bot">
            <CardLabel>Runs by Bot</CardLabel>
            {result.byBot.length ? (
              <div data-slot="usage-rows">
                {result.byBot.map((row) => (
                  <CardRunRow key={row.botId} row={row} total={result.total} />
                ))}
              </div>
            ) : (
              <p className="org-use-none">No runs in this period.</p>
            )}
          </section>
        </div>
      ) : null}
    </SettingsReadCard>
  );
}

/** See pricing, as the page links it: OpenBot's pricing page, in a new tab. */
function PricingLink() {
  return (
    <a
      className="inline-flex items-center gap-1 self-start rounded-md font-medium text-primary text-xs underline-offset-2 outline-none hover:underline focus-visible:underline focus-visible:ring-3 focus-visible:ring-ring"
      href={PRICING_URL}
      rel="noopener noreferrer"
      target="_blank"
    >
      {SEE_PRICING}
      <IconExternalLink aria-hidden className="size-3.5" />
    </a>
  );
}

export function PlanPriceCard({
  result,
  state,
  message,
}: {
  result?: PlanPriceResult;
  state: SettingsToolCallState;
  message?: string;
}) {
  const [screen] = result?.screens ?? [];
  const price = result?.price ?? null;
  return (
    <SettingsReadCard
      caption={
        result
          ? price
            ? "What your plan costs each month, as it stands today"
            : "No price to show"
          : undefined
      }
      icon={IconCreditCard}
      reason={message}
      state={state}
      title={screen?.label ?? "Estimate your bill"}
      // Only a price opens its page: nobody else is shown one there either.
      {...(screen && price
        ? { link: { to: screen.path, label: openScreen(screen.label) } }
        : {})}
    >
      {result ? (
        <div
          className="flex flex-col gap-3"
          data-org-card=""
          data-plan-price={result.why}
        >
          {price ? (
            <>
              <PriceBreakdown price={price} />
              <p className="org-estimate-note">{ESTIMATE_NOTE}</p>
            </>
          ) : (
            <p className="text-sm" role="status">
              {result.notes[0] ??
                "Your organization's plan has no price to show here."}
            </p>
          )}
          <PricingLink />
        </div>
      ) : null}
    </SettingsReadCard>
  );
}
