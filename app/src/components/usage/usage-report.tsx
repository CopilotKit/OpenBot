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
import {
  exportTokenUsageFile,
  type TokenUsage,
  type TokenUsageGrouping,
  type TokenUsageGroupRow,
  type TokenUsageInterval,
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

/** The scheme's chart colors, one for each of the five largest groups, in their order. */
const SERIES = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
] as const;
/** The same five as a row's swatch, so a row and its bars read as one. */
const SWATCHES = [
  "bg-chart-1",
  "bg-chart-2",
  "bg-chart-3",
  "bg-chart-4",
  "bg-chart-5",
] as const;
/** What the five leave over: drawn without a color, since it is no one group. */
const OTHER = "var(--muted-foreground)";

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

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<Failure | null>(null);
  const [exportCapped, setExportCapped] = useState<number | null>(null);

  /* The same days, interval and person as the screen, as one file. */
  async function exportCsv() {
    if (exporting) return;
    setExporting(true);
    setExportError(null);
    setExportCapped(null);
    try {
      const file = await exportTokenUsageFile(query);
      // A file that stopped early must say so, or it reads as the whole range.
      if (file.truncatedAt) setExportCapped(file.truncatedAt);
      const blob = new Blob([file.csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = file.filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(
        failureOf(error, "Couldn't export token usage. Try again."),
      );
    } finally {
      setExporting(false);
    }
  }

  const first = report.data?.pages[0];
  const groups = report.data?.pages.flatMap((page) => page.groups) ?? [];

  return (
    <PageShell
      action={
        <Button
          disabled={exporting}
          onClick={() => void exportCsv()}
          variant="outline"
        >
          <IconDownload />
          {exporting ? "Exporting…" : "Export CSV"}
        </Button>
      }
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
        {exportError ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(exportError)}
          </p>
        ) : null}
        {exportCapped ? (
          <p className="text-muted-foreground text-sm" role="status">
            The file has the first {exportCapped.toLocaleString()} rows, not all
            of them. Choose a shorter range to export the rest.
          </p>
        ) : null}
        {report.isPending ? null : report.error ? (
          <p className="text-destructive text-sm" role="alert">
            {loadFailure(
              report.error,
              "Couldn't load token usage. Try again in a moment.",
            )}
          </p>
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
          {report.hasNextPage ? (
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
          ) : null}
        </PageSection>
      ) : null}
    </PageShell>
  );
}

/** The range's totals as four tiles, two by two on a phone, and what to know about them. */
function Overview({
  report,
  scope,
}: {
  report: TokenUsage;
  scope: UsageScope;
}) {
  const { totals } = report;
  const input =
    totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens;
  const cached = totals.cacheReadTokens + totals.cacheWriteTokens;
  const tiles: { label: string; value: number; note?: string }[] = [
    { label: "Total tokens", value: totals.totalTokens },
    {
      label: "Input tokens",
      value: input,
      note: `${share(cached, input)} from the cache`,
    },
    {
      label: "Output tokens",
      value: totals.outputTokens,
      ...(totals.reasoningTokens > 0
        ? {
            note: `${share(totals.reasoningTokens, totals.outputTokens)} reasoning`,
          }
        : {}),
    },
    scope === "organization"
      ? { label: "People", value: report.people }
      : { label: "Requests", value: totals.requests },
  ];
  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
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
            {tile.note ? (
              <span className="text-muted-foreground text-xs">{tile.note}</span>
            ) : null}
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

/** The period's tokens as stacked bars: the five largest groups in the scheme's colors, then Other. */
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
  // The five the periods carry are the first five groups, in the same order.
  const charted = report.groups.slice(0, SERIES.length);
  const config: ChartConfig = Object.fromEntries([
    ...charted.map((group, index) => [
      `g${index}`,
      { label: nameOf(group), color: SERIES[index] },
    ]),
    ["other", { label: "Other", color: OTHER }],
  ]);
  const hasOther = report.periods.some((period) => period.otherTokens > 0);
  const data = report.periods.map((period) => ({
    start: period.start,
    ...Object.fromEntries(
      charted.map((group, index) => [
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
    ...charted.flatMap((group, index) =>
      group.totals.totalTokens > 0 ? [`g${index}`] : [],
    ),
    ...(hasOther ? ["other"] : []),
  ];
  return (
    <Card className="mt-2 p-4" data-slot="usage-chart">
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
      {groups.map((group, index) => {
        const input =
          group.totals.inputTokens +
          group.totals.cacheReadTokens +
          group.totals.cacheWriteTokens;
        // A group none of whose requests said how many tokens they used says that, not "0 input".
        const unreported =
          group.totals.requests > 0 &&
          group.totals.unreportedRequests === group.totals.requests;
        const about = [
          group.email ?? (groupBy === "model" ? group.provider : null),
          ...(unreported
            ? [
                group.totals.requests === 1
                  ? "1 request didn't say how many tokens it used"
                  : `${exact(group.totals.requests)} requests didn't say how many tokens they used`,
              ]
            : [
                `${compact(input)} input`,
                `${compact(group.totals.outputTokens)} output`,
              ]),
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <Fragment key={group.key ?? "none"}>
            {index > 0 ? <Separator /> : null}
            <Item data-usage-group={group.key ?? ""} size="sm">
              <ItemContent>
                <ItemTitle>
                  {SWATCHES[index] && group.totals.totalTokens > 0 ? (
                    <span
                      aria-hidden
                      className={`size-2 shrink-0 ${SWATCHES[index]}`}
                    />
                  ) : null}
                  <span className="min-w-0 truncate">{nameOf(group)}</span>
                </ItemTitle>
                <ItemDescription>{about}</ItemDescription>
              </ItemContent>
              <ItemActions className="flex-col items-end gap-0.5">
                <span
                  className="font-medium text-sm tabular-nums"
                  title={`${exact(group.totals.totalTokens)} tokens`}
                >
                  {compact(group.totals.totalTokens)}
                </span>
                <span className="text-muted-foreground text-xs tabular-nums">
                  {share(group.totals.totalTokens, whole)}
                </span>
              </ItemActions>
            </Item>
          </Fragment>
        );
      })}
    </PageRows>
  );
}
