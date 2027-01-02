import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { IconChartBar, IconDownload } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  UsageDays,
  UsageRows,
  UsageTop,
  WhatCounts,
} from "@/components/org-pages/usage-days";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Segmented } from "@/components/ui/segmented";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { saveFile } from "@/lib/downloads";
import {
  type Failure,
  failureOf,
  failureSaid,
  loadFailure,
} from "@/lib/load-failure";
import { modelNamer } from "@/lib/models/names";
import {
  availableModelsQueryOptions,
  modelCatalogueQueryOptions,
} from "@/lib/models/queries";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import {
  exportTokenUsageFile,
  type TokenUsage,
  type TokenUsageGrouping,
  type TokenUsageGroupRow,
  type TokenUsageInterval,
  type TokenUsageQuery,
  tokenUsageQueryOptions,
} from "@/lib/token-usage/queries";
import {
  compact,
  defaultInterval,
  exact,
  GROUP_BY,
  GROUPINGS,
  INTERVALS,
  NO_KEY,
  periodName,
  periodTick,
  RANGES,
  share,
  type UsageRange,
  type UsageSearch,
  usageQuery,
} from "@/lib/token-usage/view";
import { cn } from "@/lib/utils";

/**
 * Admin's Usage, and a person's own in Settings: how many tokens model calls used, over a week, a
 * month, a quarter or a year, by day, week or month, and by person, team, Bot or model.
 *
 * Shaped as the leaders shape it (Claude's and ChatGPT's admin analytics, Cursor's team analytics,
 * OpenAI's and Anthropic's usage dashboards): presets for the range, the totals as tiles, one bar
 * chart of the period's tokens stacked by the five largest groups with the rest as Other, the groups
 * ranked largest first under it, and the same days as a CSV file. Tokens are split as Anthropic's
 * and OpenAI's consoles split them: input, cache, output.
 *
 * `scope` is whose: `organization` is everybody's, for an admin; `mine` is the signed-in person's,
 * which anybody may read, grouped by Bot or model only (a person is in their own teams).
 */
export type UsageScope = "organization" | "mine";

const GROUPINGS_FOR: Record<UsageScope, readonly TokenUsageGrouping[]> = {
  organization: ["person", "team", "bot", "model"],
  mine: ["bot", "model"],
};

/**
 * The scheme's chart colors, one for each of the five largest groups, in their order. Shared with
 * the card a Bot draws for `get_usage` (settings-tools/usage-card.tsx), so the two read alike.
 */
export const SERIES = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
] as const;
/** The same five as a row's swatch, so a row and its bars read as one. */
export const SWATCHES = [
  "bg-chart-1",
  "bg-chart-2",
  "bg-chart-3",
  "bg-chart-4",
  "bg-chart-5",
] as const;
/** What the five leave over: drawn without a color, since it is no one group. */
export const OTHER = "var(--muted-foreground)";

/**
 * Export CSV: the same days, interval and person as one file, saved by the browser. The Usage
 * screens' button and the `get_usage` card's both press this, so the file and its notices are one.
 */
export function useUsageExport() {
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<Failure | null>(null);
  const [exportCapped, setExportCapped] = useState<number | null>(null);

  async function exportCsv(query: Omit<TokenUsageQuery, "groupBy">) {
    if (exporting) return;
    setExporting(true);
    setExportError(null);
    setExportCapped(null);
    try {
      const file = await exportTokenUsageFile(query);
      // A file that stopped early must say so, or it reads as the whole range.
      if (file.truncatedAt) setExportCapped(file.truncatedAt);
      saveFile({
        name: file.filename,
        blob: new Blob([file.csv], { type: "text/csv;charset=utf-8" }),
      });
    } catch (error) {
      setExportError(
        failureOf(error, "Couldn't export token usage. Try again."),
      );
    } finally {
      setExporting(false);
    }
  }

  return { exporting, exportError, exportCapped, exportCsv };
}

/** What the export said, under the button: a failure, or a file that stopped early. */
export function UsageExportNotices({
  error,
  capped,
}: {
  error: Failure | null;
  capped: number | null;
}) {
  return (
    <>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      {capped ? (
        <p className="text-muted-foreground text-sm" role="status">
          The file has the first {capped.toLocaleString()} rows, not all of
          them. Choose a shorter range to export the rest.
        </p>
      ) : null}
    </>
  );
}

export function UsagePage({
  scope,
  search,
  onSearch,
}: {
  scope: UsageScope;
  search: UsageSearch;
  onSearch: (next: UsageSearch) => void;
}) {
  const range: UsageRange = search.range ?? "30d";
  const interval = search.interval ?? defaultInterval(range);
  const choices = GROUPINGS_FOR[scope];
  const groupBy =
    search.groupBy && choices.includes(search.groupBy)
      ? search.groupBy
      : (choices[0] as TokenUsageGrouping);
  const person = scope === "mine" ? "me" : undefined;
  /*
   * Today is read once a view: a report asked again a second later asks for the same days, so a
   * chart left open past midnight keeps its days until the view changes.
   */
  const [today] = useState(() => new Date());
  const query = usageQuery({ range, interval, groupBy }, person, today);
  const report = useInfiniteQuery(tokenUsageQueryOptions(query));

  /* The same days, interval and person as the screen, as one file. */
  const { exporting, exportError, exportCapped, exportCsv } = useUsageExport();

  const first = report.data?.pages[0];
  const groups = report.data?.pages.flatMap((page) => page.groups) ?? [];
  const redesign = useRedesignDrawn();
  const nameOf = useGroupName(scope, groupBy);

  const exportButton = (
    <Button
      disabled={exporting}
      onClick={() => void exportCsv(query)}
      variant="outline"
    >
      <IconDownload />
      {exporting ? "Exporting…" : "Export CSV"}
    </Button>
  );
  const failed = report.error ? (
    <p className="text-destructive text-sm" role="alert">
      {loadFailure(
        report.error,
        "Couldn't load token usage. Try again in a moment.",
      )}
    </p>
  ) : null;
  const more = report.hasNextPage ? (
    <div className="mt-3 flex justify-center">
      <Button
        disabled={report.isFetchingNextPage}
        onClick={() => void report.fetchNextPage()}
        size="sm"
        variant="outline"
      >
        {report.isFetchingNextPage ? "Loading…" : "Show more"}
      </Button>
    </div>
  ) : null;

  // The new design: the total and the range, one bar a period, and each group's share.
  if (redesign)
    return (
      <PageShell action={exportButton} phoneTitle="Usage" title="Usage">
        <div className="org-sized">
          <UsageTop
            onRange={(value) =>
              onSearch({ ...search, range: value, interval: undefined })
            }
            range={range}
            totalTokens={first?.totals.totalTokens}
          />
          <UsageExportNotices capped={exportCapped} error={exportError} />
          {report.isPending ? null : failed ? (
            failed
          ) : first && first.totals.requests === 0 ? (
            <PageEmpty icon={IconChartBar} title="No usage yet">
              {scope === "organization"
                ? "Tokens appear here once a Bot answers someone in these days."
                : "Tokens appear here once one of your Bots answers you in these days."}
            </PageEmpty>
          ) : first ? (
            <>
              <UsageDays
                interval={interval}
                key={`${range}-${interval}`}
                onInterval={(value) => onSearch({ ...search, interval: value })}
                report={first}
              />
              <PageSection
                action={
                  choices.length > 1 ? (
                    <Segmented
                      label="Group by"
                      onValueChange={(value) =>
                        onSearch({ ...search, groupBy: value })
                      }
                      options={choices.map((key) => ({
                        value: key,
                        label: GROUPINGS[key],
                      }))}
                      value={groupBy}
                    />
                  ) : undefined
                }
                description={
                  groupBy === "team"
                    ? "A person in two teams counts in both, so the teams can add up to more than the total."
                    : undefined
                }
                title={`Tokens by ${GROUP_BY[groupBy].replace(/^By /, "")}`}
              >
                <UsageRows
                  groupBy={groupBy}
                  groups={groups}
                  nameOf={nameOf}
                  whole={first.totals.totalTokens}
                />
                {more}
              </PageSection>
            </>
          ) : null}
          <WhatCounts />
        </div>
      </PageShell>
    );

  return (
    <PageShell
      action={exportButton}
      description={
        scope === "organization"
          ? "See how many tokens people's Bots used, and which people, teams, Bots and models used them."
          : "See how many tokens your Bots used for you, and on which Bots and models."
      }
      title="Usage"
    >
      <div className="flex flex-col gap-3">
        <div
          className="flex flex-wrap items-center gap-3"
          data-slot="usage-view"
        >
          <Select
            onValueChange={(value) =>
              onSearch({
                ...search,
                range: value as UsageRange,
                interval: undefined,
              })
            }
            value={range}
          >
            <SelectTrigger aria-label="Range">
              <SelectValue>{RANGES[range].label}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {(Object.keys(RANGES) as UsageRange[]).map((key) => (
                  <SelectItem key={key} value={key}>
                    {RANGES[key].label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Tabs
            onValueChange={(value) =>
              onSearch({ ...search, interval: value as TokenUsageInterval })
            }
            value={interval}
          >
            <TabsList aria-label="Interval">
              {(Object.keys(INTERVALS) as TokenUsageInterval[]).map((key) => (
                <TabsTrigger key={key} value={key}>
                  {INTERVALS[key]}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <Select
            onValueChange={(value) =>
              onSearch({ ...search, groupBy: value as TokenUsageGrouping })
            }
            value={groupBy}
          >
            <SelectTrigger aria-label="Group by">
              <SelectValue>{GROUP_BY[groupBy]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {choices.map((key) => (
                  <SelectItem key={key} value={key}>
                    {GROUP_BY[key]}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
        <UsageExportNotices capped={exportCapped} error={exportError} />
        {report.isPending ? null : failed ? (
          failed
        ) : first && first.totals.requests === 0 ? (
          <PageEmpty icon={IconChartBar} title="No usage yet">
            {scope === "organization"
              ? "Tokens appear here once a Bot answers someone in these days."
              : "Tokens appear here once one of your Bots answers you in these days."}
          </PageEmpty>
        ) : first ? (
          <Overview report={first} scope={scope} />
        ) : null}
      </div>

      {first && first.totals.requests > 0 ? (
        <PageSection
          description={
            groupBy === "team"
              ? "A person in two teams counts in both, so the teams can add up to more than the total."
              : undefined
          }
          title={GROUPINGS[groupBy]}
        >
          <UsageChart
            groupBy={groupBy}
            interval={interval}
            report={first}
            scope={scope}
          />
          <GroupRows
            groupBy={groupBy}
            groups={groups}
            report={first}
            scope={scope}
          />
          {more}
        </PageSection>
      ) : null}
    </PageShell>
  );
}

/** The range's counts, as the tiles read them: the API's own, or `get_usage`'s. */
export type UsageTotals = {
  requests: number;
  unreportedRequests: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
};

/**
 * The range's totals as four tiles, two by two on a phone, and what to know about them. `columns`
 * is `two` where the tiles sit in the narrow chat column, as the `get_usage` card draws them.
 */
export function UsageTiles({
  totals,
  people,
  scope,
  columns = "responsive",
}: {
  totals: UsageTotals;
  people: number;
  scope: UsageScope;
  columns?: "responsive" | "two";
}) {
  // The three input counts are apart: uncached, read from the cache, written to it. Only a read is
  // a hit, as Anthropic's and OpenAI's own docs measure it (read over all input), and writes are
  // shown on their own line as Claude Code shows them. Counting writes as cached made a route that
  // wrote a fifth of its input read 100%.
  const input =
    totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens;
  const tiles: { label: string; value: number; notes?: string[] }[] = [
    { label: "Total tokens", value: totals.totalTokens },
    {
      label: "Input tokens",
      value: input,
      notes: [
        `${share(totals.cacheReadTokens, input)} cache reads`,
        ...(totals.cacheWriteTokens > 0
          ? [`${share(totals.cacheWriteTokens, input)} cache writes`]
          : []),
      ],
    },
    {
      label: "Output tokens",
      value: totals.outputTokens,
      ...(totals.reasoningTokens > 0
        ? {
            notes: [
              `${share(totals.reasoningTokens, totals.outputTokens)} reasoning`,
            ],
          }
        : {}),
    },
    scope === "organization"
      ? { label: "People", value: people }
      : { label: "Requests", value: totals.requests },
  ];
  return (
    <>
      <div
        className={cn(
          "grid grid-cols-2 gap-3",
          columns === "responsive" && "md:grid-cols-4",
        )}
      >
        {tiles.map((tile) => (
          <Card
            className="flex flex-col gap-1 p-4"
            data-slot="usage-tile"
            key={tile.label}
          >
            <span className="text-muted-foreground text-xs">{tile.label}</span>
            <span
              className="font-semibold text-2xl tabular-nums tracking-tight"
              title={exact(tile.value)}
            >
              {tile.label === "People" || tile.label === "Requests"
                ? exact(tile.value)
                : compact(tile.value)}
            </span>
            {tile.notes?.map((note) => (
              <span className="text-muted-foreground text-xs" key={note}>
                {note}
              </span>
            ))}
          </Card>
        ))}
      </div>
      <p className="text-muted-foreground text-xs">
        Days are UTC.
        {totals.unreportedRequests > 0
          ? ` ${exact(totals.unreportedRequests)} ${
              totals.unreportedRequests === 1
                ? "request didn't say how many tokens it used."
                : "requests didn't say how many tokens they used."
            }`
          : null}
      </p>
    </>
  );
}

function Overview({
  report,
  scope,
}: {
  report: TokenUsage;
  scope: UsageScope;
}) {
  return (
    <UsageTiles people={report.people} scope={scope} totals={report.totals} />
  );
}

/** A group as a person reads it: its name, with a model named from the provider's listing. */
function useGroupName(scope: UsageScope, groupBy: TokenUsageGrouping) {
  // An admin reads the whole listing; anybody else what they may pick from, which is theirs to read.
  const everything = useQuery({
    ...availableModelsQueryOptions(),
    enabled: groupBy === "model" && scope === "organization",
  });
  const offered = useQuery({
    ...modelCatalogueQueryOptions(),
    enabled: groupBy === "model" && scope === "mine",
  });
  const namer = modelNamer(everything.data, offered.data);
  return (group: {
    key: string | null;
    name: string;
    provider?: string | null;
  }) => {
    if (group.key === null) return NO_KEY[groupBy];
    if (groupBy !== "model" || !group.provider) return group.name;
    const id = `${group.provider}/${group.key}`;
    const named = namer(id);
    return named === id ? group.name : named;
  };
}

/** One bar's worth: a period's start, its five largest groups' tokens, and the rest. */
export type UsageBarPeriod = {
  start: string;
  groups: { key: string | null; totalTokens: number }[];
  otherTokens: number;
};

/** One of the five largest groups, in order, as the chart's legend names it. */
export type UsageBarGroup = {
  key: string | null;
  label: string;
  totalTokens: number;
};

/**
 * The period's tokens as stacked bars: the five largest groups in the scheme's colors, then Other.
 * The Usage screens' chart, and the `get_usage` card's.
 */
export function UsageBars({
  interval,
  periods,
  charted,
  className,
}: {
  interval: TokenUsageInterval;
  periods: readonly UsageBarPeriod[];
  /** The five the periods carry: the first five groups, in the same order. */
  charted: readonly UsageBarGroup[];
  className?: string;
}) {
  const five = charted.slice(0, SERIES.length);
  const config: ChartConfig = Object.fromEntries([
    ...five.map((group, index) => [
      `g${index}`,
      { label: group.label, color: SERIES[index] },
    ]),
    ["other", { label: "Other", color: OTHER }],
  ]);
  const hasOther = periods.some((period) => period.otherTokens > 0);
  const data = periods.map((period) => ({
    start: period.start,
    ...Object.fromEntries(
      five.map((group, index) => [
        `g${index}`,
        period.groups.find((one) => one.key === group.key)?.totalTokens ?? 0,
      ]),
    ),
    other: period.otherTokens,
  }));
  /*
   * A group with no tokens over the range (a Bot run that reported none) draws no bar, so it has
   * no place in the legend or the tooltip either; its row below still says what it is.
   */
  const series = [
    ...five.flatMap((group, index) =>
      group.totalTokens > 0 ? [`g${index}`] : [],
    ),
    ...(hasOther ? ["other"] : []),
  ];
  return (
    <Card className={cn("p-4", className)} data-slot="usage-chart">
      <ChartContainer className="aspect-auto h-64 w-full" config={config}>
        <BarChart accessibilityLayer data={data} margin={{ left: 0, right: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis
            axisLine={false}
            dataKey="start"
            minTickGap={16}
            tickFormatter={(start: string) => periodTick(start, interval)}
            tickLine={false}
            tickMargin={8}
          />
          <YAxis
            axisLine={false}
            tickFormatter={(value: number) => compact(value)}
            tickLine={false}
            width={44}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={(_, payload) => {
                  const start = payload?.[0]?.payload?.start;
                  return typeof start === "string"
                    ? periodName(start, interval)
                    : null;
                }}
              />
            }
            cursor={false}
          />
          <ChartLegend
            content={
              <ChartLegendContent className="flex-wrap gap-x-4 gap-y-1" />
            }
          />
          {series.map((key) => (
            <Bar
              dataKey={key}
              fill={`var(--color-${key})`}
              isAnimationActive={false}
              key={key}
              stackId="tokens"
            />
          ))}
        </BarChart>
      </ChartContainer>
    </Card>
  );
}

function UsageChart({
  groupBy,
  interval,
  report,
  scope,
}: {
  groupBy: TokenUsageGrouping;
  interval: TokenUsageInterval;
  report: TokenUsage;
  scope: UsageScope;
}) {
  const nameOf = useGroupName(scope, groupBy);
  return (
    <UsageBars
      charted={report.groups.slice(0, SERIES.length).map((group) => ({
        key: group.key,
        label: nameOf(group),
        totalTokens: group.totals.totalTokens,
      }))}
      className="mt-2"
      interval={interval}
      periods={report.periods}
    />
  );
}

/** One group as its row reads it. `inputTokens` counts what was read from and written to the cache. */
export type UsageGroupLine = {
  key: string | null;
  name: string;
  email: string | null;
  provider: string | null;
  requests: number;
  unreportedRequests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
};

/**
 * One group's row: its swatch where its bars are in the chart, its name, how its tokens split, and
 * its share of the whole. The Usage screens' rows, and the `get_usage` card's.
 */
export function UsageGroupItem({
  group,
  groupBy,
  swatch,
  whole,
}: {
  group: UsageGroupLine;
  groupBy: TokenUsageGrouping;
  /** The chart color's class, for one of the five largest. */
  swatch?: string;
  whole: number;
}) {
  // A group none of whose requests said how many tokens they used says that, not "0 input".
  const unreported =
    group.requests > 0 && group.unreportedRequests === group.requests;
  const about = [
    group.email ?? (groupBy === "model" ? group.provider : null),
    ...(unreported
      ? [
          group.requests === 1
            ? "1 request didn't say how many tokens it used"
            : `${exact(group.requests)} requests didn't say how many tokens they used`,
        ]
      : [
          `${compact(group.inputTokens)} input`,
          `${compact(group.outputTokens)} output`,
        ]),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Item data-usage-group={group.key ?? ""} size="sm">
      <ItemContent>
        <ItemTitle>
          {swatch && group.totalTokens > 0 ? (
            <span aria-hidden className={`size-2 shrink-0 ${swatch}`} />
          ) : null}
          <span className="min-w-0 truncate">{group.name}</span>
        </ItemTitle>
        <ItemDescription>{about}</ItemDescription>
      </ItemContent>
      <ItemActions className="flex-col items-end gap-0.5">
        <span
          className="font-medium text-sm tabular-nums"
          title={`${exact(group.totalTokens)} tokens`}
        >
          {compact(group.totalTokens)}
        </span>
        <span className="text-muted-foreground text-xs tabular-nums">
          {share(group.totalTokens, whole)}
        </span>
      </ItemActions>
    </Item>
  );
}

/** Every group, largest first: its name, how its tokens split, and its share of the whole. */
function GroupRows({
  groupBy,
  groups,
  report,
  scope,
}: {
  groupBy: TokenUsageGrouping;
  groups: TokenUsageGroupRow[];
  report: TokenUsage;
  scope: UsageScope;
}) {
  const nameOf = useGroupName(scope, groupBy);
  const whole = report.totals.totalTokens;
  return (
    <PageRows className="mt-4">
      {groups.map((group, index) => (
        <Fragment key={group.key ?? "none"}>
          {index > 0 ? <Separator /> : null}
          <UsageGroupItem
            group={{
              key: group.key,
              name: nameOf(group),
              email: group.email ?? null,
              provider: group.provider ?? null,
              requests: group.totals.requests,
              unreportedRequests: group.totals.unreportedRequests,
              inputTokens:
                group.totals.inputTokens +
                group.totals.cacheReadTokens +
                group.totals.cacheWriteTokens,
              outputTokens: group.totals.outputTokens,
              totalTokens: group.totals.totalTokens,
            }}
            groupBy={groupBy}
            whole={whole}
            {...(SWATCHES[index] ? { swatch: SWATCHES[index] } : {})}
          />
        </Fragment>
      ))}
    </PageRows>
  );
}
