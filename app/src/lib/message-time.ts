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
