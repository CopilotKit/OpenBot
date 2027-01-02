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
 *
 * A LABEL MARKS A DAY THAT CHANGED, NEVER ONE THAT BECAME KNOWN. The first row with a time starts a
 * day only when nothing is above it; under rows with no time, what day those were is not known, so
 * there is no change to mark there, and the label waits for the next real one. FOUND ON STAGING 348
 * (1 Jan 2027): after Hand back, a job's thread drew its request again with no time, and its answer,
 * timed as it arrived, drew "Today" between the Bot's steps and the answer, all of it written that
 * day. The phone's day line keeps the same rule (mobile conversation.tsx `rowsOf`).
 */
export function dayStarts(
  rows: readonly { id: string; createdAt?: string }[],
  now: Date = new Date(),
): Map<string, string> {
  const starts = new Map<string, string>();
  let day: string | undefined;
  let untimedAbove = false;
  for (const row of rows) {
    const stamped = row.createdAt ? new Date(row.createdAt) : undefined;
    const at =
      stamped && !Number.isNaN(stamped.getTime())
        ? stamped
        : day === undefined
          ? undefined
          : now;
    if (!at) {
      untimedAbove = true;
      continue;
    }
    const key = at.toDateString();
    if (key === day) continue;
    const known = day !== undefined || !untimedAbove;
    day = key;
    if (known) starts.set(row.id, messageDay(at, now));
  }
  return starts;
}

/**
 * What a transcript knows of when its untimed rows arrived: the rows it held when it opened, and the
 * time each later one was first seen at the end of it.
 */
export type Arrivals = {
  readonly held: Set<string>;
  readonly at: Map<string, string>;
  /** The time each row was last seen with, so a row drawn again without it keeps it. */
  readonly known: Map<string, string>;
};

/**
 * The rows with the time each arrived, where the store gave none: a row first seen at the END of the
 * transcript after it opened was written while the person watched, so it was written now, as Slack,
 * WhatsApp and iMessage time a message the moment it is sent or lands. A row first seen above the
 * newest one already held is an older page read in, and stays untimed: no day is guessed for it.
 * `arrivals` is null when the transcript opens: every row it holds then is history.
 *
 * FOUND ON STAGING (1.5, candidate 237): no "Today" over anything, even in a new one-Bot chat. A
 * message that lands while the conversation is open carries no time until the store is read again,
 * so the first row of a new conversation had none and `dayStarts` started no day. Its hover time
 * already used the moment it drew (chat-transcript.tsx `useWrittenAt`); the day label did not ask.
 * Both now read the same rule.
 *
 * A ROW KEEPS THE TIME IT WAS SEEN WITH. A row drawn again without its time (a run carried on after
 * Hand back redraws its thread from what the run holds, which keeps no times) is the same message,
 * written when it was: it keeps the time it had, so its day stays where it was.
 */
export function withArrivalTimes<
  Row extends { id: string; createdAt?: string },
>(
  rows: readonly Row[],
  arrivals: Arrivals | null,
  now: Date = new Date(),
): { rows: readonly Row[]; arrivals: Arrivals } {
  const state: Arrivals = arrivals ?? {
    held: new Set(rows.map((row) => row.id)),
    at: new Map(),
    known: new Map(),
  };
  for (const row of rows)
    if (row.createdAt) state.known.set(row.id, row.createdAt);
  if (arrivals !== null) {
    let newest = -1;
    rows.forEach((row, index) => {
      if (state.held.has(row.id) || state.at.has(row.id)) newest = index;
    });
    rows.forEach((row, index) => {
      if (state.held.has(row.id) || state.at.has(row.id)) return;
      if (row.createdAt || index < newest) state.held.add(row.id);
      else state.at.set(row.id, now.toISOString());
    });
  }
  if (!rows.some((row) => !row.createdAt && timeOf(state, row.id)))
    return { rows, arrivals: state };
  return {
    rows: rows.map((row) => {
      const at = row.createdAt ? undefined : timeOf(state, row.id);
      return at ? { ...row, createdAt: at } : row;
    }),
    arrivals: state,
  };
}

/** The time a row was seen with, or when it arrived. */
const timeOf = (arrivals: Arrivals, id: string) =>
  arrivals.known.get(id) ?? arrivals.at.get(id);
