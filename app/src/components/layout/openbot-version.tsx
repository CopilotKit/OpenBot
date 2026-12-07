import { useQuery } from "@tanstack/react-query";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { desktopAppUpdateQueryOptions } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { cn } from "@/lib/utils";

/**
 * The version this window shows, and the name of what runs it.
 *
 * In a browser, the OpenBot release the server runs: the server's own answer, so it names what is
 * deployed rather than what this bundle was built from.
 *
 * Inside OpenBot Desktop, always the app's own version, never the server's, whether the window
 * shows OpenBot on this computer or an OpenBot it is connected to. Reported from Desktop connected
 * to OpenBot Cloud: the strip said Cloud's v1.2.10 while the app's banner offered its own update to
 * 1.2.9, which read as an update down. The OpenBot's release is in About OpenBot, beside the app's.
 * The app says its version with its update offer (`update_offer`'s `current`); a desktop app from
 * before that command says none here.
 *
 * Null when there is no version to give, as on a server built without one.
 */
export function useShownVersion(): {
  version: string | null;
  name: "OpenBot" | "OpenBot Desktop";
} {
  const inDesktop = desktopShell() !== null;
  const { data: user } = useQuery(currentUserQueryOptions());
  const { data: offer } = useQuery(desktopAppUpdateQueryOptions());
  if (inDesktop) {
    const current = offer?.current;
    return {
      version: typeof current === "string" && current.trim() ? current : null,
      name: "OpenBot Desktop",
    };
  }
  return { version: user?.openbotVersion ?? null, name: "OpenBot" };
}

/**
 * The version this window shows (`useShownVersion`), in tiny type: to the right of the person's
 * name in the account menu, at the strip's foot (`StripVersion`), and under the name in the
 * OpenDots skin. Nothing at all when there is no version to give, as in development.
 *
 * Never cut short: a build names itself `main-20261113-9` or `internal-<commit>`, longer than a
 * release's `v1.0.2`, and half of it says nothing. Where room runs out, the name beside it gives
 * way; on the strip, too narrow for it, it wraps.
 */
export function OpenBotVersion({ className }: { className?: string }) {
  const { version } = useShownVersion();
  if (!version) return null;
  return (
    <span
      className={cn("block whitespace-nowrap tabular-nums", className)}
      data-slot="openbot-version"
    >
      {/^\d/.test(version) ? `v${version}` : version}
    </span>
  );
}
