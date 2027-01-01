import type { ComponentType } from "react";
import { Badge, type Tone } from "@/components/gallery/frame";
import {
  IconBug,
  IconCalendarTime,
  IconCircleCheck,
  IconClockPlay,
  IconHistory,
  IconPlayerPlay,
  IconSearch,
} from "@/components/icons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { statusWash } from "@/components/ui/status-tint";
import {
  firstLine,
  reportDate,
  reportName,
  statusWords,
} from "@/lib/bug-reports/words";
import { type ListWords, useListWords } from "@/lib/inbox/design-words";
import { useReadOnly } from "@/lib/licence/read-only";
import { OFF_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
  GovernanceReadCard,
  type KeyedRow,
  RowGroup,
  RowList,
  WarningLine,
  whenWords,
} from "./governance-card-parts";
import type {
  ActivityEventRow,
  ActivityResult,
  BugReportRow,
  WorkRow,
} from "./governance-tool-results";
import type { SettingsToolCallState } from "./registry";
import { ScreenLink } from "./screen-link";

/**
 * `search_activity`: what Bots did, as the Activity screens show it. A page of the organization's
 * trail in Activity's words (when, what, how it ended, the Bot, who started it), a Bot's own work in
 * its Activity page's sections, and bug reports as the Bug reports list draws them, each opened from
 * its own link. A page with more after it says so: the Bot asks for the next one when the person
 * wants it, so the card offers nothing that asks the server again.
 */

const OUTCOME_BADGE: Record<
  ActivityEventRow["outcome"],
  { label: string; tone: Tone } | null
> = {
  done: { label: "Done", tone: "positive" },
  blocked: { label: "Blocked", tone: "negative" },
  failed: { label: "Failed", tone: "caution" },
  other: null,
};

/** The faint tint on rows worth stopping at, as Activity tints them. */
const OUTCOME_ROW: Record<ActivityEventRow["outcome"], string> = {
  done: "",
  blocked: statusWash.destructive,
  failed: statusWash.warning,
  other: "",
};

/** Who or what started an action with nobody watching: Activity draws it in the warning colour. */
const UNATTENDED = new Set([
  "A routine",
  "Another Bot",
  "A goal",
  "A follow-up",
]);

/** "Started by you", "Started by Sam Ortiz", "Started by a routine". */
function startedBy(event: ActivityEventRow): string {
  if (event.started === "A person" && event.who)
    return `Started by ${event.who === "You" ? "you" : event.who}`;
  if (!event.started) return "";
  if (event.started === "OpenBot") return "Started by OpenBot";
  return `Started by ${event.started.charAt(0).toLowerCase()}${event.started.slice(1)}`;
}

function eventRow(event: ActivityEventRow): KeyedRow {
  const badge = OUTCOME_BADGE[event.outcome];
  const started = startedBy(event);
  return {
    key: event.id,
    row: (
      <Item
        className={OUTCOME_ROW[event.outcome]}
        data-outcome={event.outcome}
        size="sm"
      >
        <ItemContent className="min-w-0">
          <ItemTitle className="line-clamp-2 w-auto wrap-anywhere">
            {event.what}
          </ItemTitle>
          <div className="text-xs">
            <span className="text-muted-foreground">
              {[event.bot ?? "No Bot", event.app].filter(Boolean).join(" · ")}
            </span>
            {started ? (
              <>
                <span className="text-muted-foreground"> · </span>
                <span
                  className={
                    UNATTENDED.has(event.started)
                      ? "font-medium text-warning"
                      : "text-muted-foreground"
                  }
                >
                  {started}
                </span>
              </>
            ) : null}
            <span className="text-muted-foreground">
              {" "}
              · {whenWords(event.when)}
            </span>
          </div>
          {event.detail ? (
            <div className="text-muted-foreground text-xs wrap-anywhere">
              {event.detail}
            </div>
          ) : null}
        </ItemContent>
        {badge ? (
          <ItemActions className="self-start">
            <Badge tone={badge.tone}>{badge.label}</Badge>
          </ItemActions>
        ) : null}
      </Item>
    ),
  };
}

function reportRow(report: BugReportRow): KeyedRow {
  const files =
    report.files > 0
      ? `${report.files} ${report.files === 1 ? "file" : "files"}`
      : null;
  return {
    key: String(report.number),
    row: (
      <Item data-report={report.number} size="sm">
        <ItemContent className="min-w-0">
          {/* Two lines, where the Bug reports list has room for one: the chat column is narrow. */}
          <ItemTitle className="line-clamp-2 w-auto wrap-anywhere">
            {firstLine(report.whatHappened) || reportName(report.number)}
          </ItemTitle>
          <ItemDescription className="line-clamp-none">
            {[
              reportName(report.number),
              report.reporter,
              reportDate(report.when),
              files,
            ]
              .filter(Boolean)
              .join(" · ")}
          </ItemDescription>
          <span className="mt-1 flex">
            <ScreenLink label="Open" to={report.link} />
          </span>
        </ItemContent>
        <ItemActions className="self-start">
          <span className="text-muted-foreground text-sm">
            {statusWords(report.status)}
          </span>
        </ItemActions>
      </Item>
    ),
  };
}

/**
 * A Bot's work in its Activity page's sections and order (`groupActivity`): what needs the person,
 * then what is working, what is lined up, what waits to be asked, and what is done. The tool sends
 * what is in progress as one list; the page splits it by whether it needs the person, and so does
 * this. "On demand" is the Bot page's own word for routines that run only when asked.
 */
type Section = {
  title: string;
  icon: ComponentType<{ className?: string }>;
  rows: WorkRow[];
  live: boolean;
};

function sectionsOf(
  work: NonNullable<ActivityResult["work"]>,
  words: ListWords,
): Section[] {
  return [
    {
      title: words.review,
      icon: IconClockPlay,
      rows: work.inProgress.filter((row) => row.needsYou),
      live: true,
    },
    {
      title: "Working",
      icon: IconClockPlay,
      rows: work.inProgress.filter((row) => !row.needsYou),
      live: true,
    },
    {
      title: "Scheduled",
      icon: IconCalendarTime,
      rows: work.scheduled,
      live: false,
    },
    {
      title: "On demand",
      icon: IconPlayerPlay,
      rows: work.onDemand,
      live: false,
    },
    { title: "Done", icon: IconCircleCheck, rows: work.completed, live: false },
  ];
}

function workRow(
  row: WorkRow,
  index: number,
  icon: ComponentType<{ className?: string }>,
  live: boolean,
  readOnly: boolean,
  words: ListWords,
): KeyedRow {
  const Icon = icon;
  const when = row.when ? relativeTime(row.when) : "";
  return {
    key: `${index}-${row.title}`,
    row: (
      <Item size="sm">
        <ItemMedia className="relative" variant="icon">
          <Icon />
          {live ? (
            <span
              aria-hidden="true"
              className={cn(
                "absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2 ring-card",
                row.needsYou ? "bg-warning" : "bg-success",
              )}
            />
          ) : null}
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="block w-auto truncate" title={row.title}>
            {row.title}
          </ItemTitle>
          <ItemDescription>
            {/* In the Activity page's words: a one-off lined up says when it is due in one phrase. */}
            {row.status === "due" && when && !row.needsYou
              ? readOnly
                ? OFF_WHILE_READ_ONLY
                : Date.parse(row.when) > Date.now()
                  ? `due ${when}`
                  : `was due ${when}`
              : [row.needsYou ? words.input.toLowerCase() : row.status, when]
                  .filter(Boolean)
                  .join(" · ")}
          </ItemDescription>
        </ItemContent>
      </Item>
    ),
  };
}

function BotWork({ work }: { work: NonNullable<ActivityResult["work"]> }) {
  const readOnly = useReadOnly();
  const words = useListWords();
  const shown = sectionsOf(work, words).filter(
    (section) => section.rows.length > 0,
  );
  if (shown.length === 0)
    return (
      <p className="text-muted-foreground text-sm">
        No activity yet. Tasks, routines and proactive checks show up here once
        this Bot starts them.
      </p>
    );
  return (
    <>
      {shown.map((section) => (
        <RowGroup
          key={section.title}
          label={section.title}
          rows={section.rows.map((row, index) =>
            workRow(row, index, section.icon, section.live, readOnly, words),
          )}
        />
      ))}
    </>
  );
}

/** Said under a page that has more after it: the Bot fetches the next page when asked. */
function More() {
  return (
    <p className="text-muted-foreground text-xs" data-more>
      There's more. Ask your Bot for the next page.
    </p>
  );
}

function Trail({ result }: { result: ActivityResult }) {
  const events = result.events ?? [];
  return (
    <>
      {result.action === "ask" && result.reading ? (
        <p className="flex gap-1.5 text-sm" data-reading>
          <IconSearch
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 break-words">{result.reading}</span>
        </p>
      ) : null}
      {result.unanswered ? (
        <WarningLine>{result.unanswered}</WarningLine>
      ) : null}
      {events.length > 0 ? (
        <RowList rows={events.map(eventRow)} />
      ) : (
        <p className="text-muted-foreground text-sm">
          No events match this yet.
        </p>
      )}
      {result.next ? <More /> : null}
    </>
  );
}

function Reports({ result }: { result: ActivityResult }) {
  const reports = result.reports ?? [];
  return (
    <>
      {reports.length > 0 ? (
        <RowList rows={reports.map(reportRow)} />
      ) : (
        <p className="text-muted-foreground text-sm">No bug reports yet.</p>
      )}
      {result.next ? <More /> : null}
    </>
  );
}

/** The Bot page's one line about its activity: what is running, lined up and waiting to be asked. */
function workSummary(work: ActivityResult["work"]): string | undefined {
  if (!work) return undefined;
  const parts = [
    work.inProgress.length ? `${work.inProgress.length} in progress` : null,
    work.scheduled.length ? `${work.scheduled.length} scheduled` : null,
    work.onDemand.length ? `${work.onDemand.length} on demand` : null,
  ].filter(Boolean);
  if (parts.length) return parts.join(" · ");
  return work.completed.length
    ? "Nothing running or scheduled"
    : "No tasks, routines or goals yet";
}

const TITLES: Record<ActivityResult["action"], string> = {
  bot: "Activity",
  trail: "Activity",
  ask: "Activity",
  bug_reports: "Bug reports",
};

export function ActivityCard({
  result,
  asked,
  state,
  message,
}: {
  result?: ActivityResult;
  asked: Record<string, unknown>;
  state: SettingsToolCallState;
  message?: string;
}) {
  const action =
    result?.action ??
    (typeof asked.action === "string" && asked.action in TITLES
      ? (asked.action as ActivityResult["action"])
      : "trail");
  const question =
    action === "ask" && typeof asked.question === "string"
      ? asked.question
      : null;
  const count =
    action === "bug_reports"
      ? result?.reports?.length
      : action === "bot"
        ? undefined
        : result?.events?.length;
  const noun =
    action === "bug_reports"
      ? count === 1
        ? "report"
        : "reports"
      : count === 1
        ? "event"
        : "events";
  // As Activity counts its rows: "3 events", "Newest 15 events" while there are older ones.
  const caption =
    action === "bot"
      ? workSummary(result?.work ?? null)
      : count === undefined
        ? undefined
        : count === 0
          ? `No ${noun}`
          : result?.next
            ? `Newest ${count} ${noun}`
            : `${count} ${noun}`;
  return (
    <GovernanceReadCard
      caption={caption}
      icon={action === "bug_reports" ? IconBug : IconHistory}
      reason={message}
      screens={result?.screens}
      state={state}
      title={
        question ??
        (action === "bot" && result?.bot
          ? `${result.bot}'s activity`
          : TITLES[action])
      }
      wrapTitle={Boolean(question)}
    >
      {result ? (
        action === "bot" ? (
          result.work ? (
            <BotWork work={result.work} />
          ) : null
        ) : action === "bug_reports" ? (
          <Reports result={result} />
        ) : (
          <Trail result={result} />
        )
      ) : null}
    </GovernanceReadCard>
  );
}
