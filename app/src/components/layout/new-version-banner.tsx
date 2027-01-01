import { localStore } from "@openbot/shared/browser-storage";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { IconX } from "@/components/icons";
import { TopBanner } from "@/components/layout/top-banner";
import { Button } from "@/components/ui/button";
import { thisBuild } from "@/lib/chunk-recovery";
import { servedPageQueryOptions } from "@/lib/deployment/queries";

/**
 * What the bar says: that OpenBot changed, never which version. A new page is served for a new
 * release, and also for a new build of the same release, and while a release rolls out the server's
 * version and the page's can each read either. Before, the bar said "A new version of OpenBot is
 * available." beside an About that named the same version as before (OpenBot Desktop on OpenBot
 * Cloud, 15 December 2026).
 */
export const NEW_VERSION_SENTENCE = "OpenBot has been updated.";

/**
 * How long after the OpenBot first serves a newer page it is asked again, before the bar shows. While
 * a release rolls out, servers on the old page and the new answer in turn, and a Reload can land on
 * the old one: the bar shows only once the new page is what the OpenBot serves on two asks in a row.
 */
export const NEW_VERSION_CONFIRM_MS = 30_000;

/** The served build this browser closed the bar on, kept so it stays closed until a newer one. */
export const NEW_VERSION_DISMISSED = "openbot:new-version-dismissed";

/**
 * A slim bar saying the OpenBot serves a newer page than this one, with Reload, until this person
 * closes it.
 *
 * A tab left open across a release, and OpenBot Desktop's window, keep running the page they loaded.
 * The OpenBot still serves it, but it misses every fix since and can draw newer answers badly. Found
 * on a morning brief drawn as raw JSON in a window open since before 1.2.15. Below the oldest page
 * the OpenBot serves, the update screen takes over instead (`ClientVersionGate`); this is the page
 * that still works.
 *
 * Never loads the page by itself, so a half-written message is never lost: the person chooses when,
 * as the published service-worker guides say (Chrome's Workbox, Angular, vite-plugin-pwa). A Reload
 * in the middle of a Bot's task doesn't stop it: the run goes on at the OpenBot, and the page joins
 * it again. Closing it lasts until the OpenBot serves another build, in this browser, through
 * reloads. It names no version (`NEW_VERSION_SENTENCE`), and shows only once the newer page is
 * served on two asks in a row (`NEW_VERSION_CONFIRM_MS`).
 *
 * Inside OpenBot Desktop it shows only while Desktop offers no update of its own: that bar's Update
 * and restart loads the page again too, so one bar says it (`UpdateBanner`).
 *
 * The same bar as the Desktop update's and the self-host one, packed from the left for the same
 * reason: CopilotKit's dev inspector floats over the top-right corner on localhost.
 */
export function NewVersionBanner() {
  const {
    data: served,
    dataUpdatedAt,
    refetch,
  } = useQuery(servedPageQueryOptions());
  const [loaded] = useState(thisBuild);
  const [dismissed, setDismissed] = useState(readDismissed);
  const confirmed = useConfirmed(
    served ?? null,
    dataUpdatedAt,
    loaded,
    refetch,
  );

  if (
    !served ||
    !loaded ||
    served === loaded ||
    served === dismissed ||
    served !== confirmed
  )
    return null;

  return (
    <TopBanner
      aria-label="New version of OpenBot"
      className="flex shrink-0 flex-col border-b border-border bg-muted/60 px-4 py-1.5 text-sm"
    >
      <div className="flex h-7 min-w-0 items-center gap-x-2">
        <p
          className="min-w-0 truncate text-foreground"
          title={NEW_VERSION_SENTENCE}
        >
          {NEW_VERSION_SENTENCE}
        </p>
        <span className="flex shrink-0 items-center gap-2">
          <Button
            // Foreground, not the link variant's primary, which is a mid grey on the dark bar.
            className="px-0 text-foreground underline"
            onClick={() => window.location.reload()}
            size="sm"
            variant="link"
          >
            Reload
          </Button>
          <Button
            aria-label="Dismiss"
            onClick={() => {
              writeDismissed(served);
              setDismissed(served);
            }}
            size="icon-xs"
            variant="ghost"
          >
            <IconX />
          </Button>
        </span>
      </div>
    </TopBanner>
  );
}

/**
 * The newer page the OpenBot served on two asks in a row, or null. An answer naming a page other
 * than this one and the last answer is asked again after `NEW_VERSION_CONFIRM_MS`.
 */
function useConfirmed(
  served: string | null,
  answeredAt: number,
  loaded: string | null,
  askAgain: () => unknown,
): string | null {
  const last = useRef<{ at: number; build: string | null } | null>(null);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  useEffect(() => {
    if (!answeredAt || last.current?.at === answeredAt) return;
    const before = last.current?.build;
    last.current = { at: answeredAt, build: served };
    if (!served || served === loaded) return;
    if (served === before) {
      setConfirmed(served);
      return;
    }
    const again = setTimeout(askAgain, NEW_VERSION_CONFIRM_MS);
    return () => clearTimeout(again);
  }, [served, answeredAt, loaded, askAgain]);
  return confirmed;
}

/** Without the browser's storage, closing it lasts for this page only. */
function readDismissed(): string | null {
  try {
    return localStore().getItem(NEW_VERSION_DISMISSED);
  } catch {
    return null;
  }
}

function writeDismissed(build: string) {
  try {
    localStore().setItem(NEW_VERSION_DISMISSED, build);
  } catch {
    // Closed for this page only.
  }
}
