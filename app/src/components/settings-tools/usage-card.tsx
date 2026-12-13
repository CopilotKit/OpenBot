import { dateTimeFormat } from "@openbot/shared/time-text";
import { Fragment } from "react";
import { IconChartBar, IconDownload } from "@/components/icons";
import { PageRows } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  SWATCHES,
  UsageBars,
  UsageExportNotices,
  UsageGroupItem,
  UsageTiles,
  useUsageExport,
} from "@/components/usage/usage-report";
import { GROUPINGS, NO_KEY, RANGES } from "@/lib/token-usage/view";
import { CardLabel } from "./admin-card-parts";
import type { SettingsToolCallState } from "./registry";
import { openScreen, ScreenLink } from "./screen-link";
import { SettingsReadCard } from "./settings-read-card";
import type { UsageResult } from "./usage-tool-results";

/**
 * `get_usage`: how many tokens model calls used, drawn as the Usage screen draws it, from the
 * screen's own pieces (usage-report.tsx): the four tiles, the bars stacked by the five largest
 * groups with the rest as Other, and the groups largest first, each with its share. Stacked for the
 * chat column: the tiles two by two, the chart and the rows full width under them.
 *
 * Export CSV downloads the same days, interval and person, through the person's own session and
 * the screen's own export, so the file is what the screen would give them. A page after the first
 * draws its rows only; a page with more after it says so, and the Bot asks for the next one.
 */

const BY: Record<UsageResult["interval"], string> = {
  day: "by day",
  week: "by week",
  month: "by month",
};

const DAY = dateTimeFormat({
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** The days, as the screen's range names them, or as two dates. */
function daysWords(result: UsageResult): string {
  if (result.range) return RANGES[result.range].label;
  const day = (iso: string) => DAY.format(new Date(`${iso}T00:00:00Z`));
  return result.from === result.to
    ? day(result.from)
    : `${day(result.from)} to ${day(result.to)}`;
}

function Rows({
  result,
  first,
}: {
  result: UsageResult;
  /** The first page: its five largest carry the chart's colors. */
  first: boolean;
}) {
  // The Usage page's own rows: divided, on the card itself, never in a filled box.
  return (
    <PageRows className="mt-0">
      {result.groups.map((group, index) => (
        <Fragment key={group.key ?? "none"}>
          {index > 0 ? <Separator /> : null}
          <UsageGroupItem
            group={{
              ...group,
              name: group.key === null ? NO_KEY[result.groupBy] : group.name,
            }}
            groupBy={result.groupBy}
            whole={result.totals.totalTokens}
            {...(first && SWATCHES[index] ? { swatch: SWATCHES[index] } : {})}
          />
        </Fragment>
      ))}
    </PageRows>
  );
}

function Report({ result }: { result: UsageResult }) {
  const scope = result.action;
  if (result.totals.requests === 0)
    return (
      <p className="text-muted-foreground text-sm" data-usage-empty>
        No usage yet.{" "}
        {scope === "organization"
          ? "Tokens appear here once a Bot answers someone in these days."
          : "Tokens appear here once one of your Bots answers you in these days."}
      </p>
    );
  const first = result.periods !== null;
  const heading = GROUPINGS[result.groupBy];
  return (
    <>
      {result.periods ? (
        <>
          <div className="flex flex-col gap-3">
            <UsageTiles
              columns="two"
              people={result.people}
              scope={scope}
              totals={result.totals}
            />
          </div>
          <UsageBars
            charted={result.groups.map((group) => ({
              key: group.key,
              label: group.key === null ? NO_KEY[result.groupBy] : group.name,
              totalTokens: group.totalTokens,
            }))}
            interval={result.interval}
            periods={result.periods}
          />
        </>
      ) : null}
      <section data-section={heading}>
        <CardLabel>
          {first
            ? heading
            : // "Bot" is a name and keeps its capital; the others are words.
              `More ${heading === "Bots" ? heading : heading.toLowerCase()}`}
        </CardLabel>
        {result.groupBy === "team" ? (
          <p className="mb-1.5 text-muted-foreground text-xs">
            A person in two teams counts in both, so the teams can add up to
            more than the total.
          </p>
        ) : null}
        <Rows first={first} result={result} />
        {result.next ? (
          <p className="mt-1.5 text-muted-foreground text-xs" data-more>
            There's more. Ask your Bot for the next page.
          </p>
        ) : null}
      </section>
    </>
  );
}

/** Export CSV and the screen, at the foot of the card. */
function Footer({ result }: { result: UsageResult }) {
  const { exporting, exportError, exportCapped, exportCsv } = useUsageExport();
  const [screen] = result.screens;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button
          disabled={exporting}
          onClick={() =>
            void exportCsv({
              from: result.from,
              to: result.to,
              interval: result.interval,
              ...(result.action === "mine" ? { person: "me" as const } : {}),
            })
          }
          size="sm"
          variant="outline"
        >
          <IconDownload />
          {exporting ? "Exporting…" : "Export CSV"}
        </Button>
        {screen ? (
          // In a row of its own, so it centres beside the button (the link starts itself at the top).
          <span className="flex">
            <ScreenLink label={openScreen(screen.label)} to={screen.path} />
          </span>
        ) : null}
      </div>
      <UsageExportNotices capped={exportCapped} error={exportError} />
    </div>
  );
}

export function UsageCard({
  result,
  asked,
  state,
  message,
}: {
  result?: UsageResult;
  asked: Record<string, unknown>;
  state: SettingsToolCallState;
  message?: string;
}) {
  const action =
    result?.action ??
    (asked.action === "organization" ? "organization" : "mine");
  const caption = result
    ? `${daysWords(result)}, ${BY[result.interval]}`
    : undefined;
  return (
    <SettingsReadCard
      caption={caption}
      icon={IconChartBar}
      reason={message}
      state={state}
      title={action === "organization" ? "Everyone's usage" : "Your usage"}
    >
      {result ? (
        <div className="flex flex-col gap-4" data-usage>
          <Report result={result} />
          <Footer result={result} />
        </div>
      ) : null}
    </SettingsReadCard>
  );
}
