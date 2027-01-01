import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  type Billing,
  billingKey,
  billingStatus,
  billingUrlOf,
} from "@/lib/licence/billing";
import {
  BILLING_PAGE_URL,
  CONNECT,
  CONNECT_FIRST,
  connectsFirst,
  MANAGEMENT_PATH,
  needsConnecting,
  type PlanBilling,
  paidByNewKey,
} from "@/lib/licence/billing-words";
import { refreshBillingMutationOptions } from "@/lib/licence/mutations";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/** How often to ask after coming back from the billing page, and for how long before stopping. */
const CHECK_EVERY_MS = 5_000;
const CHECK_FOR_MS = 2 * 60 * 1000;

/** What a payment, a card or keeping the plan changes: the status, or when it is set to lock. */
function settledBy(billing: Billing | null | undefined): string {
  return `${billingStatus(billing)}|${billing?.locksAt ?? ""}`;
}

export type BillingCheck = {
  /** `away`: the billing page was opened from here. `stopped`: nothing changed in the time given. */
  phase: "idle" | "away" | "checking" | "stopped";
  /** The billing page was opened: check once the person is back. */
  opened: () => void;
  checkNow: () => void;
  /** Ask once and say nothing of it: for a screen that opens on somebody who may have paid already. */
  askOnce: () => void;
};

/**
 * Follow a payment made on the billing page, which opens beside OpenBot. Once the person is back here,
 * the server is asked every few seconds until the state changes, and stops after two minutes, when
 * Check again asks once more. A question that fails is asked again like any other. The server asks
 * CopilotKit then and there, connected or not.
 *
 * Paid on an OpenBot that isn't connected, the person is taken to Managed updates, to connect it.
 */
export function useBillingCheck(): BillingCheck {
  const { mutateAsync: refresh } = useMutation(
    refreshBillingMutationOptions(queryClient),
  );
  const navigate = useNavigate();
  const [phase, setPhase] = useState<BillingCheck["phase"]>("idle");
  const opened = useCallback(() => setPhase("away"), []);
  const checkNow = useCallback(() => setPhase("checking"), []);
  const askOnce = useCallback(
    () => void refresh().catch(() => undefined),
    [refresh],
  );

  useEffect(() => {
    if (phase !== "away") return;
    const back = () => {
      if (document.visibilityState === "visible") setPhase("checking");
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [phase]);

  useEffect(() => {
    if (phase !== "checking") return;
    const held = () => queryClient.getQueryData<Billing | null>(billingKey);
    const before = settledBy(held());
    const until = Date.now() + CHECK_FOR_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    const ask = async () => {
      await refresh().catch(() => undefined);
      if (over) return;
      if (settledBy(held()) !== before) {
        setPhase("idle");
        if (needsConnecting(held())) void navigate({ to: MANAGEMENT_PATH });
      } else if (Date.now() + CHECK_EVERY_MS > until) setPhase("stopped");
      else timer = setTimeout(ask, CHECK_EVERY_MS);
    };
    void ask();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [navigate, phase, refresh]);

  return { phase, opened, checkNow, askOnce };
}

/**
 * An organization's own plan is paid for on a page of this same site, which opens in this tab and comes
 * back to OpenBot, as adding a card does. OpenBot Desktop's window opens no new tab for its own site.
 */
const onThisSite = (url: string): boolean =>
  new URL(url).origin === window.location.origin;

/**
 * The one way on for somebody who can pay: the billing page, in a new tab. Where this OpenBot isn't
 * connected for managed updates it is connecting it, first while its key still can (`connectsFirst`) and
 * otherwise once somebody has paid. While the billing page's address isn't known, a connected OpenBot asks
 * for it again.
 */
export function PayAction({
  billing,
  check,
  className: given,
  children,
}: {
  billing: PlanBilling;
  check: BillingCheck;
  className: string;
  children: ReactNode;
}) {
  // Merged here, for every caller: raw, an outlined button's border is lost under a transparent one.
  const className = cn(given);
  if (connectsFirst(billing, Date.now()))
    return (
      <Link className={className} to={MANAGEMENT_PATH}>
        {needsConnecting(billing) ? CONNECT : CONNECT_FIRST}
      </Link>
    );
  const url =
    billingUrlOf(billing) ?? (billing.connected ? null : BILLING_PAGE_URL);
  if (url === null)
    return (
      <button
        className={className}
        disabled={check.phase === "checking"}
        onClick={check.checkNow}
        type="button"
      >
        Get the billing page
      </button>
    );
  return (
    <a
      className={className}
      href={url}
      // No payment is heard of here until the new key is in, so there is nothing to check on coming back.
      onClick={paidByNewKey(billing, Date.now()) ? undefined : check.opened}
      {...(onThisSite(url) ? {} : { rel: "noreferrer", target: "_blank" })}
    >
      {children}
    </a>
  );
}

/**
 * Where the check stands, for a screen with room to say it: under way, or stopped with Check again. With
 * `offered`, Check again is there before that too, for whoever paid somewhere else.
 */
export function BillingCheckLine({
  check,
  offered = false,
}: {
  check: BillingCheck;
  offered?: boolean;
}) {
  if (check.phase === "checking")
    return (
      <p className="text-muted-foreground text-sm" role="status">
        Checking for your payment…
      </p>
    );
  if (check.phase !== "stopped" && !offered) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {check.phase === "stopped" ? (
        <p className="text-muted-foreground text-sm" role="status">
          Nothing has changed yet.
        </p>
      ) : (
        <p className="text-muted-foreground text-sm">Already paid?</p>
      )}
      <Button onClick={check.checkNow} size="sm" variant="outline">
        Check again
      </Button>
    </div>
  );
}
