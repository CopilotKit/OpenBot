/**
 * How a figure in an artifact is written, the same in the app, in a PDF and in an exported deck.
 *
 * A column type (`currency`, `percent`, `date`, ...) or a value format (`compact`, ...) decides it.
 * Percent takes a fraction: 0.12 is 12%. Formatting never throws: a value that does not fit its
 * format is written as it is.
 */
import { formatDateTime } from "../time-text";
import type { CellValue, ColumnType, ValueFormat } from "./kinds";

export type FormatOptions = {
  format?: ValueFormat | ColumnType;
  currency?: string;
  decimals?: number;
  locale?: string;
};

export function formatValue(
  value: CellValue | undefined,
  options: FormatOptions = {},
): string {
  if (value === null || value === undefined) return "";
  const { format = "number", currency = "USD", decimals, locale } = options;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (format === "date" || format === "datetime") {
    return formatDate(String(value), format === "datetime", locale);
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return String(value);
  }
  const digits = (fallback: number) => ({
    minimumFractionDigits: decimals ?? 0,
    maximumFractionDigits: decimals ?? fallback,
  });
  try {
    switch (format) {
      case "currency":
        return new Intl.NumberFormat(locale, {
          style: "currency",
          currency,
          ...digits(Math.abs(value) >= 100 ? 0 : 2),
        }).format(value);
      case "percent":
        return new Intl.NumberFormat(locale, {
          style: "percent",
          ...digits(1),
        }).format(value);
      case "compact":
        return new Intl.NumberFormat(locale, {
          notation: "compact",
          maximumFractionDigits: decimals ?? 1,
        }).format(value);
      default:
        return new Intl.NumberFormat(locale, digits(2)).format(value);
    }
  } catch {
    return String(value);
  }
}

/** A compact figure for an axis or a tight label, keeping the currency or percent sign. */
export function formatCompact(
  value: number,
  options: FormatOptions = {},
): string {
  const { format = "number", currency = "USD", locale } = options;
  try {
    if (format === "percent") {
      return new Intl.NumberFormat(locale, {
        style: "percent",
        maximumFractionDigits: 1,
      }).format(value);
    }
    if (format === "currency") {
      return new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(value);
    }
    return new Intl.NumberFormat(locale, {
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(value);
  } catch {
    return String(value);
  }
}

/**
 * A change written with its sign and up to one decimal: +12%, −34.6%. One decimal at any size, so
 * −34.59% reads −34.6% on a card, as it does in the table beside it, and never −35%.
 */
export function formatChange(change: number, locale?: string): string {
  const text = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
    signDisplay: "exceptZero",
  }).format(change);
  return text.replace("-", "−");
}

function formatDate(value: string, withTime: boolean, locale?: string) {
  // A bare date is a calendar day, not midnight in UTC, so it never shifts a day in the viewer's zone.
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = day
    ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]))
    : new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return formatDateTime(
    date,
    {
      year: "numeric",
      month: "short",
      day: "numeric",
      ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
    },
    locale,
  );
}

/** The value a cell sorts by: numbers as numbers, dates as times, text case-insensitively. */
export function sortKey(
  value: CellValue | undefined,
  type: ColumnType = "text",
): number | string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (type === "date" || type === "datetime") {
    const time = Date.parse(value);
    return Number.isNaN(time) ? value.toLowerCase() : time;
  }
  if (type === "number" || type === "currency" || type === "percent") {
    if (!value.trim()) return "";
    const plain = Number(value);
    if (Number.isFinite(plain)) return plain;
    const digits = value.replace(/[^0-9.-]/g, "");
    const number = digits ? Number(digits) : NaN;
    return Number.isFinite(number) ? number : value.toLowerCase();
  }
  return value.toLowerCase();
}

/** Compare two sort keys: numbers before text, empties last. */
export function compareKeys(
  a: number | string,
  b: number | string,
  direction = 1,
): number {
  if (a === "" && b !== "") return 1;
  if (b === "" && a !== "") return -1;
  if (typeof a === "number" && typeof b === "number")
    return direction * (a - b);
  if (typeof a === "number") return -1;
  if (typeof b === "number") return 1;
  return direction * a.localeCompare(b);
}
