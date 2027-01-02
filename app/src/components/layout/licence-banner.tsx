import { sessionStore } from "@openbot/shared/browser-storage";
import { formatDate } from "@openbot/shared/time-text";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useReducer, useState } from "react";
import { IconX } from "@/components/icons";
import { TopBanner } from "@/components/layout/top-banner";
import { AskForMoreTimeDialog } from "@/components/licence/ask-for-more-time";
import { PayAction, useBillingCheck } from "@/components/licence/billing-check";
import { WhenEnded } from "@/components/licence/when-ended";
import { Button, buttonVariants } from "@/components/ui/button";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  type LicenceRenewal,
  renewLicenceMutationOptions,
} from "@/lib/desktop/mutations";
import {
  type DesktopLicence,
  desktopLicenceQueryOptions,
} from "@/lib/desktop/queries";
import { useNow } from "@/lib/elapsed";
import { type Billing, billingStatus } from "@/lib/licence/billing";
import {
  ADD_CARD,
  CONNECT,
  cardExpiresDay,
  cardExpiresSentence,
  cardOnFile,
  MANAGEMENT_PATH,
  needsConnecting,
  type PlanBilling,
  paidByNewKey,
  paidNotConnectedSentence,
  trialSentence,
  UPDATE_CARD,
  withTrialKey,
} from "@/lib/licence/billing-words";
import {
  asksForLicence,
  licenceQueryOptions,
  licenceStanding,
  licenceToWarnOf,
} from "@/lib/licence/queries";
import { didToday, markToday } from "@/lib/licence/today";
import { useBilling } from "@/lib/licence/use-billing";
import { LICENSE_PATH, licenceSentence } from "@/lib/licence/words";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Shown from this many days before the license ends, as JetBrains' IDEs warn in-product. */
export const LICENCE_WARN_DAYS = 14;
/** In the last days, and once it has ended, it can't be closed. */
export const LICENCE_INSIST_DAYS = 3;

/**
 * Where a person switches the organization their browser signs in to. CopilotKit's approval page
 * signs the CLI in to the organization the browser has open, with no way to name another, so a
 * license of another organization needs this first (OpenBot Desktop's `ORGANIZATION_SWITCH_URL`).
 */
export const ORGANIZATION_SWITCH_URL =
  "https://dashboard.operations.copilotkit.ai/org";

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

/** A press in the bar. Foreground, not the link variant's primary, a mid grey on the dark bar. */
const PRESS = "px-0 text-foreground underline";
const PRESS_LINK = cn(buttonVariants({ size: "sm", variant: "link" }), PRESS);

/**
 * The bar every license notice draws: one line saying where the license stands, what to press, a
 * Dismiss where it can be closed, and what follows from it on the lines under it.
 */
function LicenceBar({
  said,
  pending,
  actions,
  onDismiss,
  wraps = false,
  label = "OpenBot license",
  children,
}: {
  said: string;
  /** What a screen reader calls the bar. */
  label?: string;
  /** Never cut short: what to press goes under the sentence where both don't fit on one line. */
  wraps?: boolean;
  /** What is under way, in place of everything to press. */
  pending?: string | undefined;
  actions?: ReactNode;
  onDismiss?: (() => void) | undefined;
  children?: ReactNode;
}) {
  return (
    <TopBanner
      aria-label={label}
      className="flex shrink-0 flex-col border-b border-border bg-muted/60 px-4 py-1.5 text-sm"
    >
      {/* One line, as tall as its buttons, as the update banner is. A sentence too long for a
          narrow window is cut short, with the whole of it on hover, unless the bar wraps. */}
      <div
        className={cn(
          "flex min-w-0 items-center gap-x-2",
          wraps ? "min-h-7" : "h-7",
          // With only Dismiss to press, it stays beside the sentence.
          wraps && actions && "flex-wrap",
        )}
      >
        <p
          className={cn("min-w-0 text-foreground", !wraps && "truncate")}
          title={said}
        >
          {said}
        </p>
        {pending ? (
          <p className="shrink-0 text-muted-foreground" role="status">
            {pending}
          </p>
        ) : (
          <span className="flex shrink-0 items-center gap-2">
            {actions}
            {onDismiss ? (
              <Button
                aria-label="Dismiss"
                onClick={onDismiss}
                size="icon-xs"
                variant="ghost"
              >
                <IconX />
              </Button>
            ) : null}
          </span>
        )}
      </div>
      {children}
    </TopBanner>
  );
}

/**
 * The license bar at the top of OpenBot: the free license of the backend OpenBot Desktop runs on this
 * computer, for whoever uses it, or the license of an OpenBot a company runs itself, for its admins.
 * One at a time, in one bar.
 */
export function LicenceBanner() {
  const desktop = useQuery(desktopLicenceQueryOptions());
  // The Desktop app is still answering: wait, so one bar never gives way to the other.
  if (desktop.isLoading) return null;
  return desktop.data ? <DesktopLicenceBanner /> : <ServerLicenceBanner />;
}

/**
 * What the billing state asks for, where the plan has one, and otherwise the end of the license of an
 * OpenBot a company runs itself. Nothing until that is known, so one never gives way to the
 * other.
 */
function ServerLicenceBanner() {
  const { billing: answer, isPending } = useBilling();
  const user = useQuery(currentUserQueryOptions()).data;
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const licence = useQuery({
    ...licenceQueryOptions(),
    enabled: asksForLicence(capabilities, user?.role),
  }).data;
  if (isPending) return null;
  const billing = answer && withTrialKey(answer, licence);
  const status = billingStatus(billing);
  // A bar of their own, over every page (`BillingBanner`).
  if (status === "payment_failed" || status === "locked") return null;
  const expires =
    billing?.canPay === true ? cardExpiresDay(billing.cardExpiresOn) : null;
  if (billing !== null && expires !== null && !needsConnecting(billing))
    return <CardExpiresBar billing={billing} day={expires} />;
  if (billing === null || status === "none") return <LicenceEndBanner />;
  // Only somebody who can add a card hears of a trial, and only while there is one to add.
  if (status === "trial" && billing.canPay && !cardOnFile(billing))
    return <TrialBar billing={billing} />;
  if (needsConnecting(billing)) return <ConnectBar billing={billing} />;
  return null;
}

/**
 * Paid, on an OpenBot that isn't connected, for the admins who can connect it: its license renews only over
 * that connection, so this stays, a day at a time, until there is one.
 */
function ConnectBar({ billing }: { billing: Billing }) {
  const user = useQuery(currentUserQueryOptions()).data;
  const now = useNow(60_000);
  const [, drawAgain] = useReducer((presses: number) => presses + 1, 0);
  if (!user || didToday("closed-connect", user.id, now)) return null;
  return (
    <LicenceBar
      actions={
        <Link className={PRESS_LINK} to={MANAGEMENT_PATH}>
          {CONNECT}
        </Link>
      }
      onDismiss={() => {
        markToday("closed-connect", user.id, Date.now());
        drawAgain();
      }}
      said={paidNotConnectedSentence(billing)}
      wraps
    />
  );
}

/** A trial that ends unless a card is added, for the admins who can: the days left, and both ways on. */
function TrialBar({ billing }: { billing: PlanBilling }) {
  const user = useQuery(currentUserQueryOptions()).data;
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const licence = useQuery({
    ...licenceQueryOptions(),
    enabled: asksForLicence(capabilities, user?.role),
  }).data;
  const now = useNow(60_000);
  const check = useBillingCheck();
  const [asking, setAsking] = useState(false);
  const [, drawAgain] = useReducer((presses: number) => presses + 1, 0);
  if (!user || didToday("closed", user.id, now)) return null;
  const mark = (what: "closed" | "asked") => {
    markToday(what, user.id, Date.now());
    drawAgain();
  };
  return (
    <LicenceBar
      actions={
        <>
          <PayAction billing={billing} check={check} className={PRESS_LINK}>
            {ADD_CARD}
          </PayAction>
          {paidByNewKey(billing, now) ? (
            <Link className={PRESS_LINK} to={LICENSE_PATH}>
              Put in a new key
            </Link>
          ) : null}
          {didToday("asked", user.id, now) ? (
            <span className="text-muted-foreground" role="status">
              Request sent
            </span>
          ) : licence?.canRequestMoreTime ? (
            <Button
              className={PRESS}
              onClick={() => setAsking(true)}
              size="sm"
              variant="link"
            >
              Ask for more time
            </Button>
          ) : null}
        </>
      }
      onDismiss={() => mark("closed")}
      said={trialSentence(billing, now)}
      wraps
    >
      <AskForMoreTimeDialog
        onOpenChange={setAsking}
        onSent={() => mark("asked")}
        open={asking}
      />
    </LicenceBar>
  );
}

/**
 * The card that pays for the plan expires within the month, for whoever can replace it, on a license of
 * the company's own and on an organization's own plan. Nothing stops for it by itself: the payment after
 * it would fail. Closing it lasts for the day.
 */
function CardExpiresBar({ billing, day }: { billing: Billing; day: string }) {
  const user = useQuery(currentUserQueryOptions()).data;
  const now = useNow(60_000);
  const check = useBillingCheck();
  const [, drawAgain] = useReducer((presses: number) => presses + 1, 0);
  if (!user || didToday("closed-card", user.id, now)) return null;
  return (
    <LicenceBar
      actions={
        <PayAction billing={billing} check={check} className={PRESS_LINK}>
          {UPDATE_CARD}
        </PayAction>
      }
      onDismiss={() => {
        markToday("closed-card", user.id, Date.now());
        drawAgain();
      }}
      label="Card"
      said={cardExpiresSentence(day)}
      wraps
    />
  );
}

/**
 * The end of a self-hosted OpenBot's license, for its admins: a trial's every day, a paid license's
 * from when the server says to warn of it (`warnFrom`), and either once it has ended, with what that
 * means. With Ask for more time, and Put in a new key to the steps on Admin's License page.
 *
 * GitLab, Grafana and Mattermost warn their admins in the product the same way, before the end and
 * after it, and only them. Closing it lasts for the day, for this person: Mattermost's can be closed
 * too, and a license nobody hears about again stops OpenBot at its next restart.
 *
 * Nobody else sees it, and for nobody else is the license asked for (`asksForLicence`).
 */
function LicenceEndBanner() {
  const user = useQuery(currentUserQueryOptions()).data;
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const asks = asksForLicence(capabilities.data, user?.role);
  const licence = useQuery({ ...licenceQueryOptions(), enabled: asks });
  const now = useNow(60_000, Boolean(asks && licence.data));
  const [asking, setAsking] = useState(false);
  const [, drawAgain] = useReducer((presses: number) => presses + 1, 0);
  const standing = asks ? licenceStanding(licence.data, now) : null;

  if (!user || !standing || !licenceToWarnOf(standing, now)) return null;
  if (didToday("closed", user.id, now)) return null;
  const asked = didToday("asked", user.id, now);

  const mark = (what: "closed" | "asked") => {
    markToday(what, user.id, Date.now());
    drawAgain();
  };

  return (
    <LicenceBar
      actions={
        <>
          {asked ? (
            <span className="text-muted-foreground" role="status">
              Request sent
            </span>
          ) : licence.data?.canRequestMoreTime ? (
            <Button
              className={PRESS}
              onClick={() => setAsking(true)}
              size="sm"
              variant="link"
            >
              Ask for more time
            </Button>
          ) : null}
          <Link
            className={cn(
              buttonVariants({ size: "sm", variant: "link" }),
              PRESS,
            )}
            to={LICENSE_PATH}
          >
            Put in a new key
          </Link>
        </>
      }
      onDismiss={() => mark("closed")}
      said={licenceSentence(standing)}
      // The day is what the bar is for, so it's never the part a narrow window cuts.
      wraps
    >
      {standing.ended ? (
        <p className="text-muted-foreground">
          <WhenEnded kind={standing.kind} />
        </p>
      ) : null}
      <AskForMoreTimeDialog
        onOpenChange={setAsking}
        onSent={() => mark("asked")}
        open={asking}
      />
    </LicenceBar>
  );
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
 * another organization's license it names that organization, with Switch organization and the
 * sign-in to it (as JetBrains' IDEs ask for the account that holds the license). That sign-in signs
 * this computer out first, so it asks before it does. One that lands in the same organization again
 * says so, with the step. Otherwise it says to get help.
 *
 * Closing it lasts for this launch, and only while more than three days are left. The same bar as
 * the update banner (`UpdateBanner`), so it reads as OpenBot's own.
 */
function DesktopLicenceBanner() {
  const licence = useQuery(desktopLicenceQueryOptions());
  const renew = useMutation(renewLicenceMutationOptions(queryClient));
  const [dismissed, setDismissed] = useState(false);
  /** Sign in to another organization was pressed: asked first, since it signs this computer out. */
  const [confirming, setConfirming] = useState(false);
  const now = useNow(60_000, Boolean(licence.data));
  const notice = licenceNotice(licence.data, now);
  const expiresAt = licence.data?.expiresAt ?? null;

  if (!notice) return null;
  if (renew.data?.step === "renewed") return null;
  if (!notice.insists && (dismissed || dismissedFor(expiresAt))) return null;

  const said = sentence(notice, renew.isError ? undefined : renew.data);

  return (
    <LicenceBar
      actions={
        renew.data?.step === "agreement" && !renew.isError ? (
          <>
            <a
              className={cn(
                buttonVariants({ size: "sm", variant: "link" }),
                PRESS,
              )}
              href={renew.data.url}
              rel="noreferrer"
              target="_blank"
            >
              Read the license agreement
            </a>
            <Button
              className={PRESS}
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
            className={PRESS}
            onClick={() => renew.mutate({ signIn: true })}
            size="sm"
            variant="link"
          >
            Sign in to renew
          </Button>
        ) : renew.data?.step === "other-organization" &&
          !renew.isError &&
          confirming ? (
          <>
            <Button
              className={PRESS}
              onClick={() => setConfirming(false)}
              size="sm"
              variant="link"
            >
              Cancel
            </Button>
            <Button
              className={PRESS}
              onClick={() => {
                setConfirming(false);
                renew.mutate({ signIn: true, switchAccount: true });
              }}
              size="sm"
              variant="link"
            >
              Sign out and continue
            </Button>
          </>
        ) : renew.data?.step === "other-organization" && !renew.isError ? (
          <>
            <a
              className={cn(
                buttonVariants({ size: "sm", variant: "link" }),
                PRESS,
              )}
              href={ORGANIZATION_SWITCH_URL}
              rel="noreferrer"
              target="_blank"
            >
              Switch organization
            </a>
            <Button
              className={PRESS}
              onClick={() => setConfirming(true)}
              size="sm"
              variant="link"
            >
              Sign in to {renew.data.licenceOrganization}
            </Button>
          </>
        ) : renew.data?.step === "get-help" && !renew.isError ? null : (
          <Button
            className={PRESS}
            onClick={() => renew.mutate({})}
            size="sm"
            variant="link"
          >
            Renew
          </Button>
        )
      }
      onDismiss={
        notice.insists
          ? undefined
          : () => {
              dismissFor(expiresAt);
              setDismissed(true);
            }
      }
      pending={
        renew.isPending
          ? renew.variables?.signIn
            ? "Finish signing in in your browser…"
            : "Renewing…"
          : undefined
      }
      said={said}
    >
      {renew.data?.step === "other-organization" &&
      !renew.isError &&
      !renew.isPending ? (
        <p
          className="text-muted-foreground"
          role={renew.data.again && !confirming ? "status" : undefined}
        >
          {confirming
            ? `This signs OpenBot on this computer out of ${renew.data.signedInOrganization}, then opens the sign-in for ${renew.data.licenceOrganization}.`
            : renew.data.again
              ? `You're still signed in to ${renew.data.signedInOrganization}. Switch your browser to ${renew.data.licenceOrganization} with Switch organization, then sign in again.`
              : `You're signed in to ${renew.data.signedInOrganization}. To renew it, switch your browser to ${renew.data.licenceOrganization} with Switch organization, then sign in to ${renew.data.licenceOrganization}.`}
        </p>
      ) : null}
      {renew.isError ? (
        <p className="text-destructive" role="alert">
          Couldn't renew your license. Try again.
        </p>
      ) : null}
    </LicenceBar>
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
  // Short, as the bar's one line is: who it is signed in to is said on the line under it.
  if (renewal?.step === "other-organization")
    return `This license belongs to ${renewal.licenceOrganization}.`;
  if (step === "get-help")
    return "OpenBot couldn't renew your license. Report a bug from Help to get it fixed.";
  if (notice.ended) return "Your free OpenBot license has ended.";
  const day = formatDate(notice.endsAt ?? 0, {
    day: "numeric",
    month: "short",
  });
  return `Your free OpenBot license ends on ${day}.`;
}
