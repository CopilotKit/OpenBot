import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { IconChartBar, IconChevronDown } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-parts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import {
  botUsageQueryOptions,
  DEFAULT_USAGE_DAYS,
  USAGE_DAYS,
  type UsageDays,
  usageDaysOf,
} from "@/lib/bot-usage/queries";
import { botTiles, footnote, periodLabel } from "@/lib/bot-usage/words";
import { BotAuditLog } from "./audit-log";
import { BotRunTraceView } from "./run-trace";
import {
  MostActiveRows,
  PerDayChart,
  UsageFailure,
  UsageTiles,
  useModelName,
} from "./usage-parts";

/**
 * A Bot's Activity tab, in Bot Admin: how the Bot was used over the last 7, 30 or 90 days, each
 * number beside the same number of days before. Conversations, the people using it out of everyone
 * who may, its runs with the failed ones beside them, the runs its routines and triggers started with
 * those their condition skipped, estimated spend and the model most of it went to; then the
 * conversations per day as bars, and the people who used it most.
 *
 * NEVER A WORD ANYBODY WROTE. The answer carries counts and names only, so a Bot admin sees that the
 * Bot is used and by whom, never what was said, as Microsoft 365's agent Activity, Glean's agent
 * insights and Claude's analytics show it.
 *
 * Drawn only where the server offers Bot Admin (`useBotAdmin`); nothing at all anywhere else. For
 * the Bot's owner, its Bot admins and the organization's admins: anybody else is refused, and this
 * says the server's sentence. The tab's route owns the period in its address (`?days=30`): give
 * `days` and `onDaysChange` to keep it there, or leave them out and the tab keeps it itself.
 *
 * Under it, for the organization's admins alone, the Bot's Audit log (audit-log.tsx); a run's trace
 * opens in place of the tab (run-trace.tsx), kept the same way by `trace` and `onTraceChange`.
 */
export function BotActivity({
  botId,
  days: asked,
  onDaysChange,
  trace: askedTrace,
  onTraceChange,
}: {
  botId: string;
  days?: UsageDays;
  onDaysChange?: (days: UsageDays) => void;
  /** The run whose trace is open in place of the tab (`?trace=`), for an admin. */
  trace?: string | null;
  onTraceChange?: (runId: string | null) => void;
}) {
  const offered = useBotAdmin();
  const [own, setOwn] = useState<UsageDays>(asked ?? DEFAULT_USAGE_DAYS);
  const [ownTrace, setOwnTrace] = useState<string | null>(askedTrace ?? null);
  const days = onDaysChange ? (asked ?? DEFAULT_USAGE_DAYS) : own;
  const trace = onTraceChange ? (askedTrace ?? null) : ownTrace;
  const choose = (next: UsageDays) =>
    onDaysChange ? onDaysChange(next) : setOwn(next);
  const openTrace = (runId: string | null) =>
    onTraceChange ? onTraceChange(runId) : setOwnTrace(runId);
  if (!offered) return null;
  // A run's trace opens in place of the tab, as the prototype opens it, with a way back.
  if (trace)
    return (
      <BotRunTraceView
        botId={botId}
        onBack={() => openTrace(null)}
        runId={trace}
      />
    );
  return (
    <div className="flex flex-col gap-3" data-slot="bot-activity">
      <PeriodMenu days={days} onChange={choose} />
      <ActivityBody botId={botId} days={days} />
      <BotAuditLog botId={botId} onOpenTrace={openTrace} />
    </div>
  );
}

/** "Showing Last 30 days ▾": the prototype's period menu, one of 7, 30 or 90 days. */
export function PeriodMenu({
  days,
  onChange,
}: {
  days: UsageDays;
  onChange: (days: UsageDays) => void;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="text-muted-foreground text-sm">Showing</span>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={`Period: ${periodLabel(days)}`}
              size="sm"
              variant="outline"
            />
          }
        >
          {periodLabel(days)}
          <IconChevronDown
            className="text-muted-foreground"
            data-icon="inline-end"
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          <DropdownMenuRadioGroup
            onValueChange={(value) => onChange(usageDaysOf(value))}
            value={String(days)}
          >
            {USAGE_DAYS.map((each) => (
              <DropdownMenuRadioItem key={each} value={String(each)}>
                {periodLabel(each)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function ActivityBody({ botId, days }: { botId: string; days: UsageDays }) {
  const usage = useQuery(botUsageQueryOptions(botId, days));
  const modelName = useModelName();
  // Pending renders nothing: an empty Activity would otherwise flash for the read.
  if (usage.isPending) return null;
  if (usage.error)
    return (
      <UsageFailure
        error={usage.error}
        own="Couldn't load how this Bot is used. Try again in a moment."
      />
    );
  const data = usage.data;
  const used =
    data.conversations.value > 0 ||
    data.runs.value > 0 ||
    data.scheduledRuns.value > 0;
  if (!used)
    return (
      <PageEmpty icon={IconChartBar} title="No activity yet">
        Numbers show here once someone talks to this Bot, or a routine or
        trigger runs it, in these days.
      </PageEmpty>
    );
  return (
    <>
      <UsageTiles tiles={botTiles(data, data.days, modelName)} />
      <p className="text-muted-foreground text-xs">
        {footnote(data.spend.unpricedRequests)}
      </p>
      <PageSection title="Conversations per day">
        <PerDayChart className="mt-2" days={data.days} perDay={data.perDay} />
      </PageSection>
      <PageSection
        description="Who had the most conversations with it. What anybody wrote is never shown."
        title="Most active"
      >
        {data.mostActive.length > 0 ? (
          <PageRows>
            <MostActiveRows people={data.mostActive} />
          </PageRows>
        ) : (
          <PageEmpty>Nobody talked to it in these days.</PageEmpty>
        )}
      </PageSection>
    </>
  );
}
