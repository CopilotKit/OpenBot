/*
 * A destructive or warning tint, for a screen that draws one where `Alert` or `Badge` doesn't fit
 * whole: a banner across a panel, a row in a list, a line of a diff, a status pill in a table, a
 * callout on a slide. A screen takes its tint from here and never writes `bg-destructive/10` or a
 * `dark:` strength of its own (docs/design-system.md, "Status fills").
 *
 * - `statusFill` is the alert's: 10% in light, 20% in dark. Under words in `foreground`, or in the
 *   status's own color where it stands on the page, a card or a menu (tokens/tests/status-fill.test.ts
 *   holds them at 4.5:1 there). At 10% over the dark blue-gray surfaces a red came out gray.
 * - `statusWash` is half of it, for a row or a card that is only marked, not alarmed: 5% in light,
 *   10% in dark. `statusWashHover` is the same row under the pointer, at the fill's strength.
 * - `statusInk` is the badge's: the status's color as words on its 10% tint, in light and dark. A
 *   pill or an icon's tile, which may stand on a muted row, where at 20% its words fall under 4.5:1.
 */

type Tone = "destructive" | "warning";

export const statusFill: Record<Tone, string> = {
  destructive: "bg-destructive/10 dark:bg-destructive/20",
  warning: "bg-warning/10 dark:bg-warning/20",
};

export const statusWash: Record<Tone, string> = {
  destructive: "bg-destructive/5 dark:bg-destructive/10",
  warning: "bg-warning/5 dark:bg-warning/10",
};

export const statusWashHover: Record<Tone, string> = {
  destructive: "hover:bg-destructive/10 dark:hover:bg-destructive/20",
  warning: "hover:bg-warning/10 dark:hover:bg-warning/20",
};

export const statusInk: Record<Tone, string> = {
  destructive: "bg-destructive/10 text-destructive",
  warning: "bg-warning/10 text-warning",
};
