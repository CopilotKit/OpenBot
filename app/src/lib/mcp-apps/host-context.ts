import type { Theme } from "@/lib/artifacts/bridge";

/**
 * What OpenBot tells an MCP Apps widget about where it is drawn: light or dark, and OpenBot's look
 * in the spec's own variable names (MCP Apps 2026-01-26, "Theming"), so a widget that reads them
 * draws in OpenBot's colors, type and corners. Claude passes its theme the same way.
 *
 * Each value is read from OpenBot's tokens as the document draws them now (`documentTheme`), so a
 * skin or an organization's theme reaches the widget too. Only the variables a token answers are
 * sent; the spec lets a host send any of them, and a widget falls back to its own for the rest.
 */

/** The spec's `HostContext`, as much of it as OpenBot sends. */
export type McpAppHostContext = {
  theme: "light" | "dark";
  platform: "web" | "desktop";
  displayMode: "inline";
  availableDisplayModes: ["inline"];
  locale?: string;
  timeZone?: string;
  styles: { variables: Record<string, string> };
};

/** `color` at a tenth over `surface`, as a status color's tint is drawn on a card. */
const tint = (color: string | undefined, surface: string | undefined) =>
  color && surface
    ? `color-mix(in oklab, ${color} 10%, ${surface})`
    : undefined;

/** The spec's variables, each from the OpenBot token that means the same. */
export function hostVariables(
  theme: Theme,
  fonts: { sans?: string; mono?: string } = {},
): Record<string, string> {
  const t = theme.tokens;
  const radius = t.radius;
  const scaled = (times: number) =>
    radius ? `calc(${radius} * ${times})` : undefined;
  const all: Record<string, string | undefined> = {
    // A widget is drawn on a card, so the card is its first background.
    "--color-background-primary": t.card,
    "--color-background-secondary": t.muted,
    "--color-background-tertiary": t.secondary,
    "--color-background-inverse": t.foreground,
    "--color-background-ghost": "transparent",
    "--color-background-info": tint(t["in-progress"], t.card),
    "--color-background-danger": tint(t.destructive, t.card),
    "--color-background-success": tint(t.success, t.card),
    "--color-background-warning": tint(t.warning, t.card),
    "--color-background-disabled": t.muted,
    "--color-text-primary": t["card-foreground"] ?? t.foreground,
    "--color-text-secondary": t["muted-foreground"],
    "--color-text-tertiary": t["muted-foreground"],
    "--color-text-inverse": t.background,
    "--color-text-ghost": t["muted-foreground"],
    "--color-text-info": t["in-progress"],
    "--color-text-danger": t.destructive,
    "--color-text-success": t.success,
    "--color-text-warning": t.warning,
    "--color-text-disabled": t["muted-foreground"],
    "--color-border-primary": t.border,
    "--color-border-secondary": t.input,
    "--color-border-tertiary": t.border,
    "--color-border-inverse": t.background,
    "--color-border-ghost": "transparent",
    "--color-border-info": t["in-progress"],
    "--color-border-danger": t.destructive,
    "--color-border-success": t.success,
    "--color-border-warning": t.warning,
    "--color-border-disabled": t.border,
    "--color-ring-primary": t.ring,
    "--color-ring-secondary": t.ring,
    "--color-ring-inverse": t.background,
    "--color-ring-info": t["in-progress"],
    "--color-ring-danger": t.destructive,
    "--color-ring-success": t.success,
    "--color-ring-warning": t.warning,
    "--font-sans": fonts.sans,
    "--font-mono": fonts.mono,
    "--font-weight-normal": "400",
    "--font-weight-medium": "500",
    "--font-weight-semibold": "600",
    "--font-weight-bold": "700",
    // Tailwind's own type scale, which OpenBot's text is set on.
    "--font-text-xs-size": "12px",
    "--font-text-sm-size": "14px",
    "--font-text-md-size": "16px",
    "--font-text-lg-size": "18px",
    "--font-text-xs-line-height": "16px",
    "--font-text-sm-line-height": "20px",
    "--font-text-md-line-height": "24px",
    "--font-text-lg-line-height": "28px",
    "--font-heading-xs-size": "14px",
    "--font-heading-sm-size": "16px",
    "--font-heading-md-size": "18px",
    "--font-heading-lg-size": "20px",
    "--font-heading-xl-size": "24px",
    "--font-heading-2xl-size": "30px",
    "--font-heading-3xl-size": "36px",
    "--font-heading-xs-line-height": "20px",
    "--font-heading-sm-line-height": "24px",
    "--font-heading-md-line-height": "28px",
    "--font-heading-lg-line-height": "28px",
    "--font-heading-xl-line-height": "32px",
    "--font-heading-2xl-line-height": "36px",
    "--font-heading-3xl-line-height": "40px",
    // Every corner from OpenBot's one radius, as its own steps are (sm, md, lg and xl).
    "--border-radius-xs": scaled(0.4),
    "--border-radius-sm": scaled(0.6),
    "--border-radius-md": scaled(0.8),
    "--border-radius-lg": radius,
    "--border-radius-xl": scaled(1.4),
    "--border-radius-full": "9999px",
    "--border-width-regular": "1px",
  };
  return Object.fromEntries(
    Object.entries(all).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

/** The host context for a widget drawn now, in `theme`. */
export function mcpAppHostContext(
  theme: Theme,
  options: {
    desktop?: boolean;
    fonts?: { sans?: string; mono?: string };
  } = {},
): McpAppHostContext {
  let timeZone: string | undefined;
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    timeZone = undefined;
  }
  return {
    theme: theme.mode,
    platform: options.desktop ? "desktop" : "web",
    displayMode: "inline",
    availableDisplayModes: ["inline"],
    ...(typeof navigator !== "undefined" && navigator.language
      ? { locale: navigator.language }
      : {}),
    ...(timeZone ? { timeZone } : {}),
    styles: { variables: hostVariables(theme, options.fonts) },
  };
}
