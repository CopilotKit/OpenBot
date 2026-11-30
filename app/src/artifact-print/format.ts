/**
 * How a figure is written on paper: 1,234 / 1.2K / $1,234 / 12% / 3 Mar 2026.
 *
 * SEAM. The kinds slice writes the same rules once for the app, the PDF and the PPTX in
 * `shared/artifacts/format.ts` (`formatValue`, `formatCompact`, `formatChange`). Once it lands, these
 * three become re-exports of it, so a figure reads the same in the viewer and in its export.
 */
import type {
  CellValue,
  ColumnType,
  ValueFormat,
} from "@openbot/shared/artifacts/kinds";

export type FormatOptions = {
  format?: ValueFormat | ColumnType;
  currency?: string;
  decimals?: number;
};

/** The page prints in one locale, so a deck reads the same wherever it is exported. */
const LOCALE = "en-US";

export function formatValue(
  value: CellValue | undefined,
  options: FormatOptions = {},
): string {
  if (value === null || value === undefined) return "";
  const { format = "number", currency = "USD", decimals } = options;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (format === "date" || format === "datetime") {
    return formatDate(String(value), format === "datetime");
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
        return new Intl.NumberFormat(LOCALE, {
          style: "currency",
          currency,
          ...digits(Math.abs(value) >= 100 ? 0 : 2),
        }).format(value);
      case "percent":
        return new Intl.NumberFormat(LOCALE, {
          style: "percent",
          ...digits(Math.abs(value) < 0.1 ? 1 : 0),
        }).format(value);
      case "compact":
        return new Intl.NumberFormat(LOCALE, {
          notation: "compact",
          maximumFractionDigits: decimals ?? 1,
        }).format(value);
      default:
        return new Intl.NumberFormat(LOCALE, digits(2)).format(value);
    }
  } catch {
    return String(value);
  }
}

/** A short figure for an axis or a tight label, keeping the currency or percent sign. */
export function formatCompact(
  value: number,
  options: FormatOptions = {},
): string {
  const { format = "number", currency = "USD" } = options;
  try {
    if (format === "percent") {
      return new Intl.NumberFormat(LOCALE, {
        style: "percent",
        maximumFractionDigits: 0,
      }).format(value);
    }
    if (format === "currency") {
      return new Intl.NumberFormat(LOCALE, {
        style: "currency",
        currency,
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(value);
    }
    return new Intl.NumberFormat(LOCALE, {
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(value);
  } catch {
    return String(value);
  }
}

/** A change written with its sign: +12%, −5%. */
export function formatChange(change: number): string {
  const text = new Intl.NumberFormat(LOCALE, {
    style: "percent",
    maximumFractionDigits: Math.abs(change) < 0.1 ? 1 : 0,
    signDisplay: "exceptZero",
  }).format(change);
  return text.replace("-", "−");
}

function formatDate(value: string, withTime: boolean) {
  // A bare date is a calendar day, not midnight in UTC, so it never shifts a day.
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = day
    ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]))
    : new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(LOCALE, {
    year: "numeric",
    month: "short",
    day: "numeric",
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  }).format(date);
}
