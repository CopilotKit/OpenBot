/**
 * The chart palette: the scheme's chart tokens, first series first. Models do not choose series
 * colours, so a series keeps the same colour across charts, follows light and dark, and follows a
 * skin or a customer's theme that sets `--chart-1` to `--chart-5`.
 */
export const SERIES_COLOURS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
] as const;

export function seriesColour(index: number): string {
  return SERIES_COLOURS[index % SERIES_COLOURS.length] as string;
}

/**
 * Red and green mean something. Kept out of `SERIES_COLOURS` so a chart cannot accidentally colour
 * an ordinary series in the shade this app uses for a refusal. The scheme's own state tokens.
 */
export const STATE_COLOURS = {
  positive: "var(--success)",
  caution: "var(--warning)",
  negative: "var(--destructive)",
} as const;
