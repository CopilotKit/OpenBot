/*
 * The bridge's constants and the few pure checks both sides share, with no imports: the page
 * runtime (page-runtime.ts) is bundled into every artifact page, so it takes these from here
 * rather than from protocol.ts, which carries zod.
 */

/** The protocol both sides speak. A page and a host on different numbers do not connect. */
export const BRIDGE_PROTOCOL = 1 as const;

/** The version every message carries, as `v`. */
export const MESSAGE_VERSION = 1 as const;

/** What the host's one `connect` message says it is, so a page can tell it from anything else. */
export const BRIDGE_TAG = "artifact-bridge" as const;

/**
 * The tokens a host passes into a page, by name without the leading `--`: the scheme's colors
 * (tokens/src/scheme.ts) and the one radius. A page applies only these.
 */
export const THEME_TOKENS = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "success",
  "warning",
  "in-progress",
  "border",
  "input",
  "ring",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "empty-pattern-color",
  "window",
  "window-foreground",
  "sidebar",
  "sidebar-foreground",
  "sidebar-primary",
  "sidebar-primary-foreground",
  "sidebar-accent",
  "sidebar-accent-foreground",
  "sidebar-border",
  "sidebar-ring",
  "radius",
] as const;

export type ThemeToken = (typeof THEME_TOKENS)[number];

/** Limits on what crosses the bridge. Anything over them is dropped, or cut, never passed on. */
export const LIMITS = {
  /** An error's message, in characters. */
  message: 4096,
  /** An error's stack, in characters. */
  stack: 16384,
  /** A link's address, in characters. */
  url: 4096,
  /** The tallest a page may ask to be, in CSS pixels. */
  height: 100000,
  /** A call's id, capability and method names, in characters. */
  name: 128,
  /** A call's arguments, as JSON, in characters. */
  args: 262144,
  /** Calls a page may have waiting on the host at once. */
  pendingCalls: 64,
  /** Messages a page keeps for the host before it has connected. */
  queued: 256,
} as const;

/**
 * Whether `value` is safe to set as a token: a color function of plain numbers (oklch, rgb and
 * the rest, with no function nested inside, so never `url(` or `var(`), a hex color, or a length.
 * Never a `;`, a quote, a backslash or a comment.
 */
export function safeTokenValue(value: string): boolean {
  if (value.length === 0 || value.length > 96) return false;
  return (
    /^#[0-9a-f]{3,8}$/i.test(value) ||
    /^(?:oklch|oklab|rgb|rgba|hsl|hsla|lab|lch|hwb)\([0-9a-z.%/ ,+-]{1,80}\)$/i.test(
      value,
    ) ||
    /^-?(?:\d+|\d*\.\d+)(?:px|rem|em|%)?$/.test(value)
  );
}

/** Cut `text` to `limit` characters, saying it was cut. */
export function capped(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}
