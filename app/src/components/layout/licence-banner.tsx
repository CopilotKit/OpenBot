import { sessionStore } from "@openbot/shared/browser-storage";
import { formatDate } from "@openbot/shared/time-text";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { IconX } from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  type LicenceRenewal,
  renewLicenceMutationOptions,
} from "@/lib/desktop/mutations";
import {
  type DesktopLicence,
  desktopLicenceQueryOptions,
} from "@/lib/desktop/queries";
import { useNow } from "@/lib/elapsed";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Shown from this many days before the license ends, as JetBrains' IDEs warn in-product. */
export const LICENCE_WARN_DAYS = 14;
/** In the last days, and once it has ended, it can't be closed. */
export const LICENCE_INSIST_DAYS = 3;

/** Closed for this launch: kept in the window's session, which ends when OpenBot Desktop quits. */
const DISMISSED_KEY = "openbot.licence-banner.dismissed";

/** What the banner shows at `now`: nothing, the days before the end, or the end. */
export function licenceNotice(
  licence: DesktopLicence | null | undefined,
  now: number,
): { ended: boolean; endsAt: number | null; insists: boolean } | null {
  if (!licence) return null;
  const endsAt = licence.expiresAt ? Date.parse(licence.expiresAt) : Number.NaN;
  const known = Number.isFinite(endsAt);
  if (licence.licence === "expired" || (known && endsAt <= now))
    return { ended: true, endsAt: known ? endsAt : null, insists: true };
  if (licence.licence !== "valid" || !known) return null;
  const left = endsAt - now;
  if (left > LICENCE_WARN_DAYS * DAY_MS) return null;
  return {
    ended: false,
    endsAt,
    insists: left <= LICENCE_INSIST_DAYS * DAY_MS,
  };
}

function dismissedFor(expiresAt: string | null): boolean {
  try {
    return sessionStore().getItem(DISMISSED_KEY) === String(expiresAt);
  } catch {
    return false;
  }
}

function dismissFor(expiresAt: string | null) {
  try {
    sessionStore().setItem(DISMISSED_KEY, String(expiresAt));
  } catch {
    // No session storage: closed until the page is drawn again.
  }
}

/**
 * A slim bar saying when the free license of the backend OpenBot runs on this computer ends, with
 * Renew, from two weeks before and once it has ended. Only inside OpenBot Desktop, on this computer:
 * the desktop app reads the license, and refuses the question while it is connected to an OpenBot
 * elsewhere, so a browser or a connected window never shows it.
 *
 * The setup window used to say it, five days out, but it isn't on screen while OpenBot runs, and a
 * license ran out with nobody told. JetBrains' IDEs warn in the IDE from 14 days before and on every
 * start once it has ended; Claude Code renews by itself and asks only when that fails. So: Renew
 * renews in one click where nothing is needed of the person, and asks only for what CopilotKit asks:
 * its license agreement accepted again, or the CopilotKit sign-in.
 *
 * A license renewing can't reach from this sign-in has no Renew, which would be refused again: for
 * another organization's license it names that organization and offers the sign-in to it (as
 * JetBrains' IDEs ask for the account that holds the license), and otherwise it says to get help.
 *
 * Closing it lasts for this launch, and only while more than three days are left. The same bar as
 * the update banner (`UpdateBanner`), so it reads as OpenBot's own.
 */
export function LicenceBanner() {
  const licence = useQuery(desktopLicenceQueryOptions());
  const renew = useMutation(renewLicenceMutationOptions(queryClient));
  const [dismissed, setDismissed] = useState(false);
  const now = useNow(60_000, Boolean(licence.data));
  const notice = licenceNotice(licence.data, now);
  const expiresAt = licence.data?.expiresAt ?? null;

  if (!notice) return null;
  if (renew.data?.step === "renewed") return null;
  if (!notice.insists && (dismissed || dismissedFor(expiresAt))) return null;

  const said = sentence(notice, renew.isError ? undefined : renew.data);

  return (
    <aside
      aria-label="OpenBot license"
      className="flex shrink-0 flex-col border-b border-border bg-muted/60 px-4 py-1.5 text-sm"
    >
      {/* One line, as tall as its buttons, as the update banner is. A sentence too long for a
          narrow window is cut short, with the whole of it on hover. */}
      <div className="flex h-7 min-w-0 items-center gap-x-2">
        <p className="min-w-0 truncate text-foreground" title={said}>
          {said}
        </p>
        {renew.isPending ? (
          <p className="shrink-0 text-muted-foreground" role="status">
            {renew.variables?.signIn
              ? "Finish signing in in your browser…"
              : "Renewing…"}
          </p>
        ) : (
          <span className="flex shrink-0 items-center gap-2">
            {renew.data?.step === "agreement" && !renew.isError ? (
              <>
                <a
                  className={cn(
                    buttonVariants({ size: "sm", variant: "link" }),
                    "px-0 text-foreground underline",
                  )}
                  href={renew.data.url}
                  rel="noreferrer"
                  target="_blank"
                >
                  Read the license agreement
                </a>
                <Button
                  className="px-0 text-foreground underline"
                  onClick={() =>
                    renew.data?.step === "agreement" &&
                    renew.mutate({ accepted: renew.data.version })
                  }
                  size="sm"
                  variant="link"
                >
                  Accept and renew
                </Button>
              </>
            ) : renew.data?.step === "sign-in" && !renew.isError ? (
              <Button
                className="px-0 text-foreground underline"
                onClick={() => renew.mutate({ signIn: true })}
                size="sm"
                variant="link"
              >
                Sign in to renew
              </Button>
            ) : renew.data?.step === "other-organization" && !renew.isError ? (
              <Button
                className="px-0 text-foreground underline"
                onClick={() => renew.mutate({ signIn: true })}
                size="sm"
                variant="link"
              >
                Sign in to {renew.data.licenceOrganization}
              </Button>
            ) : renew.data?.step === "get-help" && !renew.isError ? null : (
              <Button
                // Foreground, not the link variant's primary, which is a mid grey on the dark bar.
                className="px-0 text-foreground underline"
                onClick={() => renew.mutate({})}
                size="sm"
                variant="link"
              >
                Renew
              </Button>
            )}
            {notice.insists ? null : (
              <Button
                aria-label="Dismiss"
                onClick={() => {
                  dismissFor(expiresAt);
                  setDismissed(true);
                }}
                size="icon-xs"
                variant="ghost"
              >
                <IconX />
              </Button>
            )}
          </span>
        )}
      </div>
      {renew.isError ? (
        <p className="text-destructive" role="alert">
          Couldn't renew your license. Try again.
        </p>
      ) : null}
    </aside>
  );
}

/** "Your free OpenBot license ends on Dec 23.", or what renewing waits on. */
function sentence(
  notice: { ended: boolean; endsAt: number | null },
  renewal: LicenceRenewal | undefined,
): string {
  const step = renewal?.step;
  if (step === "agreement") return "To renew, accept the license agreement.";
  if (step === "sign-in") return "To renew, sign in again.";
  if (renewal?.step === "other-organization")
    return `This license belongs to ${renewal.licenceOrganization}, and you're signed in to ${renewal.signedInOrganization}.`;
  if (step === "get-help")
    return "OpenBot couldn't renew your license. Report a bug from Help to get it fixed.";
  if (notice.ended) return "Your free OpenBot license has ended.";
  const day = formatDate(notice.endsAt ?? 0, {
    day: "numeric",
    month: "short",
  });
  return `Your free OpenBot license ends on ${day}.`;
}
