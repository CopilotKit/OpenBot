import { useQuery } from "@tanstack/react-query";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconChevronDown } from "@/components/icons";
import { Segmented } from "@/components/ui/segmented";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { finishAttributes } from "@/lib/finish";
import type {
  TokenUsage,
  TokenUsageGrouping,
  TokenUsageGroupRow,
  TokenUsageInterval,
} from "@/lib/token-usage/queries";
import {
  compact,
  exact,
  INTERVALS,
  periodName,
  periodTick,
  RANGES,
  share,
  type UsageRange,
} from "@/lib/token-usage/view";
import { DayBars } from "./day-bars";

/**
 * TOKENS, in the new design's parts (the design's `usage`, prototype 17316): the range's total and
 * its days over a chart of one bar a period (`DayBars`), and each group's share as a row with a small
 * bar. Usage's tokens page and Admin's Usage draw them; Usage itself counts runs (run-usage-page).
 */

/** The ranges as the design's switch names them. */
const RANGE_CHOICES = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "12m", label: "12 months" },
] as const satisfies readonly { value: UsageRange; label: string }[];

const INTERVAL_CHOICES = (Object.keys(INTERVALS) as TokenUsageInterval[]).map(
  (value) => ({ value, label: INTERVALS[value] }),
);

/** What the chart's group is called for each interval, with how to move in it. */
const CHART_LABEL: Record<TokenUsageInterval, string> = {
  day: "Daily tokens. Use the arrow keys to move between days.",
  week: "Weekly tokens. Use the arrow keys to move between weeks.",
  month: "Monthly tokens. Use the arrow keys to move between months.",
};

/** "1,204 tokens", "1 token". */
function tokens(count: number): string {
  return `${exact(count)} ${count === 1 ? "token" : "tokens"}`;
}

export function UsageTop({
  range,
  onRange,
  totalTokens,
}: {
  range: UsageRange;
  onRange: (range: UsageRange) => void;
  totalTokens: number | undefined;
}) {
  return (
    <div className="org-usage-top" data-slot="usage-top">
      <div>
        <strong
          title={totalTokens === undefined ? undefined : tokens(totalTokens)}
        >
          {totalTokens === undefined ? "–" : compact(totalTokens)}{" "}
          <span>tokens</span>
        </strong>
        <span>{RANGES[range].label}</span>
      </div>
      <Segmented
        label="Range"
        onValueChange={onRange}
        options={RANGE_CHOICES}
        value={range}
      />
    </div>
  );
}

/** The interval's switch, the period being read, the chart, and the range's two ends. */
export function UsageDays({
  interval,
  onInterval,
  report,
}: {
  interval: TokenUsageInterval;
  onInterval: (interval: TokenUsageInterval) => void;
  report: TokenUsage;
}) {
  const periods = report.periods;
  const first = periods[0];
  const last = periods.at(-1);
  return (
    <DayBars
      bars={periods.map((period) => ({
        key: period.start,
        label: `${periodName(period.start, interval)} · ${tokens(period.totals.totalTokens)}`,
        value: period.totals.totalTokens,
      }))}
      chartLabel={CHART_LABEL[interval]}
      ends={[
        first ? periodTick(first.start, interval) : "",
        interval === "day" || !last
          ? "Today"
          : periodTick(last.start, interval),
      ]}
      head={
        <Segmented
          label="Interval"
          onValueChange={onInterval}
          options={INTERVAL_CHOICES}
          value={interval}
        />
      }
    />
  );
}

/** The design's palette for groups that aren't Bots, the scheme's chart colors in order. */
const SERIES = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
] as const;

/**
 * Each group as the design's `useRow`: its mark (a Bot's orb in its finish, or a dot in the chart's
 * color), its name, a small bar of its share and its count. What the count is made of (input and
 * output, or requests that reported none) is in the row's title and read out with it.
 */
export function UsageRows({
  groupBy,
  groups,
  nameOf,
  whole,
}: {
  groupBy: TokenUsageGrouping;
  groups: readonly TokenUsageGroupRow[];
  nameOf: (group: TokenUsageGroupRow) => string;
  whole: number;
}) {
  const bots = useQuery({
    ...agentListQueryOptions(),
    enabled: groupBy === "bot",
  });
  return (
    <div data-slot="usage-rows">
      {groups.map((group, index) => {
        const name = nameOf(group);
        const bot =
          groupBy === "bot" && group.key
            ? bots.data?.find((one) => one.id === group.key)
            : undefined;
        const unreported =
          group.totals.requests > 0 &&
          group.totals.unreportedRequests === group.totals.requests;
        const about = unreported
          ? "No token counts reported"
          : `${compact(
              group.totals.inputTokens +
                group.totals.cacheReadTokens +
                group.totals.cacheWriteTokens,
            )} input · ${compact(group.totals.outputTokens)} output`;
        const color = bot
          ? "var(--bot)"
          : (SERIES[index % SERIES.length] ?? "var(--chart-1)");
        return (
          <div
            className="org-use-row"
            data-usage-group={group.key ?? ""}
            key={group.key ?? "none"}
            title={`${name}: ${tokens(group.totals.totalTokens)}, ${share(group.totals.totalTokens, whole)}. ${about}.`}
            {...(bot ? finishAttributes(bot.avatarSeed, bot.finish) : {})}
          >
            <span aria-hidden className="org-use-mark">
              {groupBy === "bot" ? (
                <BotOrb
                  finish={bot?.finish ?? null}
                  name={name}
                  seed={bot?.avatarSeed ?? null}
                  size={22}
                />
              ) : (
                <i style={{ background: color }} />
              )}
            </span>
            <span>{name}</span>
            <div aria-hidden className="org-tiny-bar">
              <span
                style={{
                  width: `${whole > 0 ? (group.totals.totalTokens / whole) * 100 : 0}%`,
                  background: color,
                }}
              />
            </div>
            <b>{compact(group.totals.totalTokens)}</b>
            <span className="sr-only">
              {`${share(group.totals.totalTokens, whole)}. ${about}.`}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** The design's "What counts as a run?", for what this page counts. */
export function WhatCounts() {
  return (
    <details className="org-more">
      <summary>
        What counts here?
        <IconChevronDown aria-hidden />
      </summary>
      <p>
        Every time a model answers for one of your Bots, the AI provider counts
        the tokens it read, from its cache too, and the tokens it wrote. Days
        start at midnight UTC.
      </p>
    </details>
  );
}
