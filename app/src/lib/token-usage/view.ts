import { searchText } from "@/lib/search-text";
import type {
  TokenUsageGrouping,
  TokenUsageInterval,
  TokenUsageQuery,
} from "./queries";

/**
 * What a Usage screen shows, as its address keeps it, and the days, periods and words that follow
 * from it. The same for Admin's Usage (everybody's) and a person's own in Settings.
 *
 * The ranges are the presets the leaders offer (Claude's analytics, OpenAI's usage dashboard, Cursor):
 * a week, a month, a quarter and a year, each ending today. Days are UTC, as the server counts them.
 */
export const RANGES = {
  "7d": { days: 7, label: "Last 7 days" },
  "30d": { days: 30, label: "Last 30 days" },
  "90d": { days: 90, label: "Last 90 days" },
  "12m": { days: 365, label: "Last 12 months" },
} as const;
export type UsageRange = keyof typeof RANGES;

export const INTERVALS: Record<TokenUsageInterval, string> = {
  day: "Day",
  week: "Week",
  month: "Month",
};

/** What each grouping is called, as a choice and as the heading over its rows. */
export const GROUPINGS: Record<TokenUsageGrouping, string> = {
  person: "People",
  team: "Teams",
  bot: "Bots",
  model: "Models",
};

/** Each grouping as the choice that picks it. */
export const GROUP_BY: Record<TokenUsageGrouping, string> = {
  person: "By person",
  team: "By team",
  bot: "By Bot",
  model: "By model",
};

/** What a group with no key is: the request had no person, team, Bot or model to put it under. */
export const NO_KEY: Record<TokenUsageGrouping, string> = {
  person: "OpenBot",
  team: "No team",
  bot: "No Bot",
  model: "Model not reported",
};

/** The address's view, every part optional: a part left out is the default. */
export type UsageSearch = {
  range?: UsageRange;
  interval?: TokenUsageInterval;
  groupBy?: TokenUsageGrouping;
};

function oneOf<T extends string>(
  value: unknown,
  values: readonly T[],
): T | undefined {
  const text = searchText(value);
  return values.includes(text as T) ? (text as T) : undefined;
}

/**
 * The view as the address has it, read as text (`searchText`) and anything else dropped. Each key
 * is left out rather than set to undefined, so a link to the screen needs no `search`.
 */
export function usageSearch(raw: Record<string, unknown>): UsageSearch {
  const range = oneOf(raw.range, Object.keys(RANGES) as UsageRange[]);
  const interval = oneOf(
    raw.interval,
    Object.keys(INTERVALS) as TokenUsageInterval[],
  );
  const groupBy = oneOf(
    raw.groupBy,
    Object.keys(GROUPINGS) as TokenUsageGrouping[],
  );
  return {
    ...(range ? { range } : {}),
    ...(interval ? { interval } : {}),
    ...(groupBy ? { groupBy } : {}),
  };
}

/**
 * The interval a range opens on when none is chosen: days for a week or a month, weeks for a
 * quarter, months for a year, so the chart has between 7 and 30 bars, as OpenAI's "Auto" does.
 */
export function defaultInterval(range: UsageRange): TokenUsageInterval {
  if (range === "90d") return "week";
  if (range === "12m") return "month";
  return "day";
}

const DAY = 86_400_000;

/** A day as the API writes it, YYYY-MM-DD, in UTC. */
export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** The days a range covers, ending today (UTC), both included. */
export function rangeDays(
  range: UsageRange,
  today: Date = new Date(),
): { from: string; to: string } {
  const to = utcDay(today);
  const from = utcDay(
    new Date(Date.parse(`${to}T00:00:00Z`) - (RANGES[range].days - 1) * DAY),
  );
  return { from, to };
}

/** The report a view asks for. */
export function usageQuery(
  view: Required<UsageSearch>,
  person: "me" | undefined,
  today?: Date,
): TokenUsageQuery {
  return {
    ...rangeDays(view.range, today),
    interval: view.interval,
    groupBy: view.groupBy,
    ...(person ? { person } : {}),
  };
}

const short = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const long = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const monthShort = new Intl.DateTimeFormat(undefined, {
  month: "short",
  // The whole year: "Dec 26" under a bar reads as the 26th of December.
  year: "numeric",
  timeZone: "UTC",
});
const monthLong = new Intl.DateTimeFormat(undefined, {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

const at = (day: string) => new Date(`${day}T00:00:00Z`);

/** A period's start under its bar: "Dec 1", or "Dec 2026" for a month. */
export function periodTick(start: string, interval: TokenUsageInterval) {
  return interval === "month"
    ? monthShort.format(at(start))
    : short.format(at(start));
}

/** A period as its tooltip names it: "Mon, Dec 1, 2026", "Week of Dec 1", "December 2026". */
export function periodName(start: string, interval: TokenUsageInterval) {
  if (interval === "month") return monthLong.format(at(start));
  if (interval === "week") return `Week of ${short.format(at(start))}`;
  return long.format(at(start));
}

const compactFormat = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
const exactFormat = new Intl.NumberFormat();
const shareFormat = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 1,
});

/** A count of tokens as a screen shows it, 1.2M, and in full where it is pointed at. */
export const compact = (value: number) => compactFormat.format(value);
export const exact = (value: number) => exactFormat.format(value);

/** What part of the whole a group is, "42%", or "0%" of nothing. */
export function share(part: number, whole: number): string {
  return shareFormat.format(whole > 0 ? part / whole : 0);
}
