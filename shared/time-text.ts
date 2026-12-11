/**
 * The one way a time or a date is written as text, so a line never breaks inside one: "10:23 AM" never
 * wraps to "10:23" over "AM", and "Dec 10" never to "Dec" over "10", however narrow the column.
 *
 * Unicode's own locale data (CLDR 42 onward) puts a narrow no-break space between a time and its AM or PM
 * for exactly this reason, but Chrome, Safari and Firefox all swap it back to an ordinary space for older
 * sites that parse their own output, so every browser hands back a time that wraps. Each formatter here
 * puts the no-break back: every space inside the time, and every space inside the date, becomes a no-break
 * space. The one place a line may still break is between a date and its time ("Dec 10, 2026," then
 * "10:23 AM"), so a long date and time still fits a phone.
 *
 * Every screen formats a date or a time through this file, never with `toLocaleString`,
 * `toLocaleDateString`, `toLocaleTimeString` or an `Intl.DateTimeFormat` of its own:
 * app/tests/time-text.test.ts fails when one does.
 */

/** The no-break space every space inside a time or a date becomes. */
export const NO_BREAK = " ";

const DATE_FIELDS = [
  "dateStyle",
  "weekday",
  "era",
  "year",
  "month",
  "day",
] as const;
const TIME_FIELDS = [
  "timeStyle",
  "dayPeriod",
  "hour",
  "minute",
  "second",
  "fractionalSecondDigits",
] as const;

/** The parts `formatToParts` gives that belong to the time rather than the date. */
const TIME_PARTS = new Set<string>([
  "hour",
  "minute",
  "second",
  "fractionalSecond",
  "dayPeriod",
  "timeZoneName",
]);

/** Every run of spaces in `text` as one no-break space, so the text never breaks across lines. */
export function unbreakable(text: string): string {
  return text.replace(/\s+/gu, NO_BREAK);
}

/**
 * Glues what a formatter wrote: the spaces inside the date and inside the time become no-break spaces,
 * and only the separator between a date and its time is left free to break.
 */
export function glueParts(parts: Intl.DateTimeFormatPart[]): string {
  const side = (part: Intl.DateTimeFormatPart | undefined) =>
    part ? (TIME_PARTS.has(part.type) ? "time" : "date") : undefined;
  let text = "";
  parts.forEach((part, index) => {
    if (part.type !== "literal") {
      text += unbreakable(part.value);
      return;
    }
    const before = side(
      parts
        .slice(0, index)
        .reverse()
        .find((p) => p.type !== "literal"),
    );
    const after = side(
      parts.slice(index + 1).find((p) => p.type !== "literal"),
    );
    const between = before && after && before !== after;
    text += between ? part.value : unbreakable(part.value);
  });
  return text;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(
  locale: string | string[] | undefined,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = JSON.stringify([locale ?? null, options]);
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, formatter);
  }
  return formatter;
}

function has(
  options: Intl.DateTimeFormatOptions,
  fields: readonly string[],
): boolean {
  return fields.some((field) => field in options);
}

function write(
  at: Date | string | number,
  options: Intl.DateTimeFormatOptions,
  locale: string | string[] | undefined,
): string {
  const date = at instanceof Date ? at : new Date(at);
  if (!Number.isFinite(date.getTime())) return "";
  return glueParts(formatterFor(locale, options).formatToParts(date));
}

const NUMERIC_DATE = {
  year: "numeric",
  month: "numeric",
  day: "numeric",
} as const;
const NUMERIC_TIME = {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
} as const;

/**
 * A formatter kept for reuse, in place of `new Intl.DateTimeFormat(locale, options)`: its `format`
 * writes what that one would, never broken inside the date or inside the time.
 */
export function dateTimeFormat(
  options: Intl.DateTimeFormatOptions,
  locale?: string | string[],
): { format: (at: Date | string | number) => string } {
  return { format: (at) => write(at, options, locale) };
}

/**
 * A date, a time, or both, as `Intl.DateTimeFormat` writes them for these options, never broken inside
 * the date or inside the time. With neither a date nor a time field it writes what `toLocaleString()`
 * does ("12/10/2026, 10:23:00 AM"). Empty for a value that isn't a date.
 */
export function formatDateTime(
  at: Date | string | number,
  options: Intl.DateTimeFormatOptions = {},
  locale?: string | string[],
): string {
  const named = has(options, DATE_FIELDS) || has(options, TIME_FIELDS);
  return write(
    at,
    named ? options : { ...NUMERIC_DATE, ...NUMERIC_TIME, ...options },
    locale,
  );
}

/**
 * A date, as `toLocaleDateString` writes it for these options ("12/10/2026" with no date field), never
 * broken inside. Empty for a value that isn't a date.
 */
export function formatDate(
  at: Date | string | number,
  options: Intl.DateTimeFormatOptions = {},
  locale?: string | string[],
): string {
  return write(
    at,
    has(options, DATE_FIELDS) ? options : { ...NUMERIC_DATE, ...options },
    locale,
  );
}

/**
 * A time of day, as `toLocaleTimeString` writes it for these options ("10:23:00 AM" with no time field),
 * never broken inside: "10:23 AM", never "10:23" over "AM". Empty for a value that isn't a date.
 */
export function formatTime(
  at: Date | string | number,
  options: Intl.DateTimeFormatOptions = {},
  locale?: string | string[],
): string {
  return write(
    at,
    has(options, TIME_FIELDS) ? options : { ...NUMERIC_TIME, ...options },
    locale,
  );
}
