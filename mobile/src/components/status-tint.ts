/*
 * A danger or warning tint, as the web app's (app/src/components/ui/status-tint.ts and
 * docs/design-system.md, "Status fills"). A screen takes its tint from here and never writes
 * `bg-danger/10` or a `dark:` strength of its own.
 *
 * - `statusFill` is a notice's: 10% in light, 20% in dark. At 10% over the dark grays a red comes
 *   out gray.
 * - `statusInk` is a badge's: the status's color as words on its 10% tint, in light and dark. At 20%
 *   its words fall under 4.5:1 on a filled row.
 */

type Tone = "danger" | "warning";

export const statusFill: Record<Tone, string> = {
  danger: "bg-danger/10 dark:bg-danger/20",
  warning: "bg-warning/10 dark:bg-warning/20",
};

export const statusInk: Record<Tone, string> = {
  danger: "bg-danger/10",
  warning: "bg-warning/10",
};
