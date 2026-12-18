import { useQuery } from "@tanstack/react-query";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import {
  DEFAULT_USAGE_DAYS,
  organizationBotUsageQueryOptions,
  type UsageDays,
} from "@/lib/bot-usage/queries";
import {
  footnote,
  organizationTiles,
  periodLabel,
} from "@/lib/bot-usage/words";
import { UsageFailure, UsageTiles, useModelName } from "./usage-parts";

/**
 * Bot Admin home's stats: the organization's Bots and how many ran, the conversations they ran in,
 * their estimated spend, and the people using a Bot out of everyone in the workspace, over the last
 * 30 days (or the `days` the home's address asks for), each against the same number of days before.
 * Counts and estimated spend only, never what anybody wrote.
 *
 * Drawn only where the server offers Bot Admin (`useBotAdmin`), and only an organization admin is
 * answered: anyone else is refused, and this says the server's sentence. The table of Bots under it
 * reads the same answer's `byBot` through `organizationBotUsageQueryOptions`, so the two are one read.
 */
export function BotAdminHomeStats({
  days = DEFAULT_USAGE_DAYS,
}: {
  days?: UsageDays;
}) {
  const offered = useBotAdmin();
  const usage = useQuery({
    ...organizationBotUsageQueryOptions(days),
    enabled: offered,
  });
  const modelName = useModelName();
  if (!offered || usage.isPending) return null;
  if (usage.error)
    return (
      <UsageFailure
        error={usage.error}
        own="Couldn't load how your Bots are used. Try again in a moment."
      />
    );
  const data = usage.data;
  return (
    <section
      aria-label={`Usage, ${periodLabel(data.days).toLowerCase()}`}
      className="flex flex-col gap-3"
      data-slot="bot-admin-home-stats"
    >
      <p className="text-muted-foreground text-sm">{periodLabel(data.days)}</p>
      <UsageTiles tiles={organizationTiles(data, data.days, modelName)} />
      <p className="text-muted-foreground text-xs">
        {footnote(data.spend.unpricedRequests)}
      </p>
    </section>
  );
}
