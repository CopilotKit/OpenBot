/**
 * How a report reads to a person: its status in plain words, its number, its date and its first
 * line. A report is saved for the OpenBot team to look at; nothing here promises an email or a reply.
 */
import { formatDate } from "@openbot/shared/time-text";

const STATUS_WORDS: Record<string, string> = {
  received: "Received",
  "looked-at": "Looked at",
  fixed: "Fixed",
  closed: "Closed",
};

/**
 * A status in plain words. The list can grow: one this app doesn't know reads as received, as the
 * API says to read it, and is never sent back.
 */
export function statusWords(status: string): string {
  return STATUS_WORDS[status] ?? "Received";
}

/** "Report #12". */
export function reportName(number: number): string {
  return `Report #${number}`;
}

/** "Dec 2, 2026", in the person's own locale. */
export function reportDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return formatDate(date, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** The first line of what went wrong, as a row's title. */
export function firstLine(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map((one) => one.trim())
    .find(Boolean);
  return line ?? "";
}
