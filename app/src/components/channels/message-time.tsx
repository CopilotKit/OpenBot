import { cn } from "@/lib/utils";

/**
 * Parse an ISO 8601 message timestamp, returning null when absent or invalid so a missing
 * timestamp draws nothing instead of a bogus date.
 */
export function parseMessageTime(
  createdAt: string | null | undefined,
): Date | null {
  if (!createdAt) return null;
  const parsed = new Date(createdAt);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Local calendar day key (`YYYY-MM-DD`) so day transitions respect the reader's time zone and DST. */
export function dayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Whether a day divider belongs before `currentCreatedAt`: true whenever it carries a valid date
 * on a different local calendar day than `previousCreatedAt` (or is the first dated message).
 */
export function shouldShowDayDivider(
  previousCreatedAt: string | null | undefined,
  currentCreatedAt: string | null | undefined,
): boolean {
  const current = parseMessageTime(currentCreatedAt);
  if (current === null) return false;
  const previous = parseMessageTime(previousCreatedAt);
  if (previous === null) return true;
  return dayKey(previous) !== dayKey(current);
}

type FormatterKind =
  | "time"
  | "sameYearTime"
  | "fullYearTime"
  | "full"
  | "sameYearDay"
  | "fullYearDay";

const FORMATTER_OPTIONS: Record<FormatterKind, Intl.DateTimeFormatOptions> = {
  time: { hour: "numeric", minute: "2-digit" },
  sameYearTime: {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  },
  fullYearTime: {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  },
  full: { dateStyle: "medium", timeStyle: "short" },
  sameYearDay: { weekday: "short", month: "short", day: "numeric" },
  fullYearDay: { month: "short", day: "numeric", year: "numeric" },
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(
  kind: FormatterKind,
  locale?: string,
): Intl.DateTimeFormat {
  const key = `${kind}:${locale ?? ""}`;
  let cached = formatterCache.get(key);
  if (!cached) {
    cached = new Intl.DateTimeFormat(locale, FORMATTER_OPTIONS[kind]);
    formatterCache.set(key, cached);
  }
  return cached;
}

/**
 * Short timestamp shown under a message: clock time for today, short date and time for earlier
 * days in the same year, and year included for previous years.
 */
export function formatMessageTime(
  createdAt: string | null | undefined,
  now: Date = new Date(),
  locale?: string,
): string | null {
  const date = parseMessageTime(createdAt);
  if (date === null) return null;
  if (dayKey(date) === dayKey(now)) {
    return getFormatter("time", locale).format(date);
  }
  if (date.getFullYear() === now.getFullYear()) {
    return getFormatter("sameYearTime", locale).format(date);
  }
  return getFormatter("fullYearTime", locale).format(date);
}

/** Full locale date and time for the `<time>` tooltip and accessible label. */
export function formatFullMessageTime(
  createdAt: string | null | undefined,
  locale?: string,
): string | null {
  const date = parseMessageTime(createdAt);
  if (date === null) return null;
  return getFormatter("full", locale).format(date);
}

/** Label for a day divider between messages: "Today", "Yesterday", or the calendar date. */
export function formatDayDivider(
  createdAt: string | null | undefined,
  now: Date = new Date(),
  locale?: string,
): string | null {
  const date = parseMessageTime(createdAt);
  if (date === null) return null;
  const key = dayKey(date);
  if (key === dayKey(now)) return "Today";
  const yesterday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
  );
  if (key === dayKey(yesterday)) return "Yesterday";
  if (date.getFullYear() === now.getFullYear()) {
    return getFormatter("sameYearDay", locale).format(date);
  }
  return getFormatter("fullYearDay", locale).format(date);
}

/**
 * Right-aligned send time under a message, with the full date and time on hover. Renders nothing
 * when the message carries no valid timestamp.
 */
export function MessageTime({
  createdAt,
  className,
}: {
  createdAt: string | null | undefined;
  className?: string;
}) {
  const short = formatMessageTime(createdAt);
  const full = formatFullMessageTime(createdAt);
  if (short === null || !createdAt) return null;
  return (
    <time
      className={cn(
        "block self-end text-right text-muted-foreground text-xs tabular-nums",
        className,
      )}
      data-slot="message-time"
      dateTime={createdAt}
      title={full ?? undefined}
    >
      <span aria-hidden="true">{short}</span>
      <span className="sr-only">{full ?? short}</span>
    </time>
  );
}

/** Day divider rendered above the first message of a new calendar day. */
export function DayDivider({
  createdAt,
  className,
}: {
  createdAt: string | null | undefined;
  className?: string;
}) {
  const label = formatDayDivider(createdAt);
  if (label === null) return null;
  return (
    <div
      className={cn("mb-4 flex items-center gap-3", className)}
      data-slot="day-divider"
    >
      <hr aria-hidden className="h-(--hairline) flex-1 border-0 bg-border" />
      <span className="shrink-0 font-medium text-muted-foreground text-xs">
        {label}
      </span>
      <hr aria-hidden className="h-(--hairline) flex-1 border-0 bg-border" />
    </div>
  );
}
