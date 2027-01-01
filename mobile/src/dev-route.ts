/** The launch argument a development build opens at (src/dev-launch-route.ts): `-openbotDevRoute <path>`. */
export const DEV_ROUTE_ARGUMENT = "openbotDevRoute";

/**
 * The path a launch argument names, or null: a path in this app ("/gallery?only=Inbox"), never an address elsewhere
 * ("//host", "https://…"), nothing with a space, and nothing that isn't text.
 */
export function devRouteFrom(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.trim();
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  if (/\s/.test(path)) return null;
  return path;
}
