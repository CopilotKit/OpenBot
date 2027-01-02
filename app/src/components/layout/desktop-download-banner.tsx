import { localStore } from "@openbot/shared/browser-storage";
import { compareVersions, RELEASE } from "@openbot/shared/client-version";
import { useState } from "react";
import { DESKTOP_DOWNLOAD_URL } from "@/components/app-sidebar/desktop-app-item";
import { IconX } from "@/components/icons";
import { NewVersionBanner } from "@/components/layout/new-version-banner";
import { TopBanner } from "@/components/layout/top-banner";
import { Button, buttonVariants } from "@/components/ui/button";
import type { DesktopAppUpdate } from "@/lib/desktop/queries";
import { cn } from "@/lib/utils";

/** What the bar says. It names no version: the download page has the newest one. */
export const NEWER_DESKTOP_SENTENCE =
  "A newer OpenBot Desktop is out. This version doesn't update itself.";

/** The test build and release this browser closed the bar on, so it stays closed until either moves. */
export const DESKTOP_DOWNLOAD_DISMISSED = "openbot:desktop-download-dismissed";

/**
 * Whether OpenBot Desktop around this page is a test build (a candidate or beta, `1.2.0-rc.5`) that
 * doesn't update itself and is older by semver than the OpenBot's own release (`release`, a
 * release or a test build of one).
 *
 * Every candidate and beta signed before test builds carried the updater is one: OpenBot Desktop
 * 1.2.0-rc.5 was still running on 16 December 2026, after 1.2.0 through 1.2.24 had shipped, and
 * nothing told the person. Their shell can't be reached any other way, but it answers the page's
 * `update_offer` with its own version and `updatesItself: false`, so the page says it.
 *
 * Never a released version, which stays under the promise that older versions keep working, and
 * never an internal build, which a developer installs by hand. A Desktop older than the field says
 * nothing.
 */
export function testBuildBehind(
  offer: Pick<DesktopAppUpdate, "current" | "updatesItself"> | undefined,
  release: string = RELEASE,
): boolean {
  if (offer?.updatesItself !== false) return false;
  const current = typeof offer.current === "string" ? offer.current.trim() : "";
  const pre = prerelease(current);
  if (!pre || internal(pre)) return false;
  // The server's release: a release, or a test build of one. Never an internal build's own.
  if (!/^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(release)) return false;
  const served = prerelease(release);
  if (served && internal(served)) return false;
  const order = compareVersions(current, release);
  return order !== undefined && order < 0;
}

/**
 * Inside OpenBot Desktop, when it offers no update of its own: on a test build that can't update
 * itself and is behind this OpenBot (`testBuildBehind`), a slim bar with Download, which opens the
 * download page in the browser, until this person closes it. Otherwise, the page's own
 * new-version bar (`NewVersionBanner`), so one bar at a time says what to update.
 *
 * As Chrome Beta, VS Code Insiders and Slack's beta move their testers on to newer builds and
 * releases, a test build that can't do it by itself is pointed at the download. Never installs or
 * reloads anything by itself. Closing it holds until the OpenBot moves to a newer release, or the
 * app to another version.
 */
export function DesktopDownloadBanner({
  offer,
  release = RELEASE,
}: {
  offer: DesktopAppUpdate | undefined;
  release?: string;
}) {
  const [dismissed, setDismissed] = useState(readDismissed);
  const closedOn = `${offer?.current ?? ""}|${release}`;
  if (!testBuildBehind(offer, release) || dismissed === closedOn) {
    return <NewVersionBanner />;
  }
  return (
    <TopBanner
      aria-label="Download OpenBot Desktop"
      className="flex shrink-0 flex-col border-b border-border bg-muted/60 px-4 py-1.5 text-sm"
    >
      <div className="flex h-7 min-w-0 items-center gap-x-2">
        <p
          className="min-w-0 truncate text-foreground"
          title={NEWER_DESKTOP_SENTENCE}
        >
          {NEWER_DESKTOP_SENTENCE}
        </p>
        <span className="flex shrink-0 items-center gap-2">
          {/* A link, as it opens a page: the bar's Reload is a button because it acts here. Drawn as
              the same link-styled button, in the foreground, not the link variant's mid grey. */}
          <a
            className={cn(
              buttonVariants({ size: "sm", variant: "link" }),
              "px-0 text-foreground underline",
            )}
            href={DESKTOP_DOWNLOAD_URL}
            rel="noopener noreferrer"
            target="_blank"
          >
            Download
          </a>
          <Button
            aria-label="Dismiss"
            onClick={() => {
              writeDismissed(closedOn);
              setDismissed(closedOn);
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

/** The prerelease part of a version (`rc.5` of `1.2.0-rc.5`), if it has one. */
function prerelease(version: string): string | undefined {
  return /^v?\d+\.\d+\.\d+-([0-9A-Za-z.-]+)$/.exec(version)?.[1];
}

function internal(pre: string): boolean {
  return pre.split(".").includes("internal");
}

/** Without the browser's storage, closing it lasts for this page only. */
function readDismissed(): string | null {
  try {
    return localStore().getItem(DESKTOP_DOWNLOAD_DISMISSED);
  } catch {
    return null;
  }
}

function writeDismissed(closedOn: string) {
  try {
    localStore().setItem(DESKTOP_DOWNLOAD_DISMISSED, closedOn);
  } catch {
    // Closed for this page only.
  }
}
