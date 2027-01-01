import { dateTimeFormat } from "@openbot/shared/time-text";

const clock = dateTimeFormat({
  hour: "numeric",
  minute: "2-digit",
});
const dayAndClock = dateTimeFormat({
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const dateAndClock = dateTimeFormat({
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const full = dateTimeFormat({
  dateStyle: "full",
  timeStyle: "short",
});

/**
 * When a message was written, as the transcript shows it on hover: "2:34 PM" today, "Dec 12, 2:34
 * PM" earlier this year, "Dec 12, 2025, 2:34 PM" before that. In the reader's own locale and zone.
 */
export function messageTime(at: Date, now: Date = new Date()): string {
  if (at.toDateString() === now.toDateString()) return clock.format(at);
  if (at.getFullYear() === now.getFullYear()) return dayAndClock.format(at);
  return dateAndClock.format(at);
}

/** The whole date, for the tooltip over a message's time: "Monday, December 15, 2026 at 2:34 PM". */
export function messageTimeInFull(at: Date): string {
  return full.format(at);
}

const weekdayAndDay = dateTimeFormat({
  weekday: "long",
  month: "long",
  day: "numeric",
});
const weekdayDayAndYear = dateTimeFormat({
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

/**
 * The day a run of messages was written, as the label over them says it, as Slack and the design
 * say it: "Today", "Yesterday", then "Monday, December 15" this year and "Monday, December 15, 2025"
 * before it. In the reader's own locale and zone.
 */
export function messageDay(at: Date, now: Date = new Date()): string {
  if (at.toDateString() === now.toDateString()) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (at.toDateString() === yesterday.toDateString()) return "Yesterday";
  if (at.getFullYear() === now.getFullYear()) return weekdayAndDay.format(at);
  return weekdayDayAndYear.format(at);
}

/**
 * Where each day starts in a conversation: the rows, by id, that are the first written on their day,
 * with that day's label (`messageDay`).
 *
 * A row with no time of its own is either one that arrived while the conversation was open, or one
 * from a store that gave none. After a row with a time it is the first kind, since the store times
 * every message it keeps from then on, so it was written now: a reply that lands today under
 * yesterday's messages starts "Today". Before any row with a time it is the second, and starts
 * nothing: no day is guessed.
 */
export function dayStarts(
  rows: readonly { id: string; createdAt?: string }[],
  now: Date = new Date(),
): Map<string, string> {
  const starts = new Map<string, string>();
  let day: string | undefined;
  for (const row of rows) {
    const stamped = row.createdAt ? new Date(row.createdAt) : undefined;
    const at =
      stamped && !Number.isNaN(stamped.getTime())
        ? stamped
        : day === undefined
          ? undefined
          : now;
    if (!at) continue;
    const key = at.toDateString();
    if (key === day) continue;
    day = key;
    starts.set(row.id, messageDay(at, now));
  }
  return starts;
}
