import { useMutation, useQuery } from "@tanstack/react-query";
import {
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { IconAlertTriangle, IconLock, IconX } from "@/components/icons";
import { everyPageBar } from "@/components/layout/every-page-bar";
import { TopBanner } from "@/components/layout/top-banner";
import { Button, buttonVariants } from "@/components/ui/button";
import { statusFill } from "@/components/ui/status-tint";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { inBackground } from "@/lib/in-background";
import { lockReason, readBillingAgain } from "@/lib/licence/billing";
import {
  billingNoticeClosedBy,
  closeBillingNotice,
  forgetClosedBillingNotice,
  onBillingNotice,
} from "@/lib/licence/billing-notice";
import {
  failedPaymentWords,
  lockedWords,
  UPDATE_CARD,
  warningCloses,
} from "@/lib/licence/billing-words";
import { billingNoticeClosedMutationOptions } from "@/lib/licence/mutations";
import { useBilling } from "@/lib/licence/use-billing";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { useCurrentOrganizationInWords } from "@/lib/organizations/queries";
import { planKeys, usePlan } from "@/lib/plan/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { BillingCheckLine, PayAction, useBillingCheck } from "./billing-check";
import {
  BillingContext,
  type HeldBilling,
  useHeldBilling,
} from "./billing-context";
import { LockedPay, MoreTime } from "./read-only";

const bar = everyPageBar(BillingBar);

/** The bar in a frame's own column, above its page. */
export const BillingBanner = bar.InFrame;

/**
 * THE ONE PLACE THAT FOLLOWS THE BILLING STATE, around everything behind sign-in: a failed payment is
 * said on every page, and a locked plan makes OpenBot read-only on every page, on a license of the
 * company's own and on an organization's own plan alike.
 *
 * Nothing here ever stands in for the app. A state not known yet, one this app doesn't know, and a read
 * that failed draw nothing and turn nothing off.
 */
export function BillingLayer({ children }: { children: ReactNode }) {
  const { billing, status, cloud } = useBilling();
  const check = useBillingCheck();
  const name = useCurrentOrganizationInWords();
  const organization = cloud ? name : undefined;
  useReadTogether(status);
  useAskAsItOpens(status === "locked" && billing?.canPay === true, check);
  const held = useMemo<HeldBilling | null>(
    () => billing && { billing, status, organization, check },
    [billing, check, organization, status],
  );
  return (
    <BillingContext.Provider value={held}>
      <bar.Layer>{children}</bar.Layer>
    </BillingContext.Provider>
  );
}

/**
 * The plan and the billing state are two answers about one payment, so a change in either reads the
 * other again: a card that failed is said at once, and once it is paid nothing goes on saying it isn't.
 */
function useReadTogether(status: string): void {
  const behind = usePlan()?.status === "past_due";
  const failed = status === "payment_failed" || status === "locked";
  const was = useRef({ behind, failed });
  useEffect(() => {
    const before = was.current;
    was.current = { behind, failed };
    if (before.behind !== behind) inBackground(readBillingAgain(queryClient));
    if (before.failed && !failed)
      inBackground(queryClient.invalidateQueries({ queryKey: planKeys.all }));
  }, [behind, failed]);
}

/** Somebody may have paid before this opened: on their phone, or in a tab closed since. */
function useAskAsItOpens(
  locked: boolean,
  { askOnce }: HeldBilling["check"],
): void {
  const organizationId = useCurrentOrganizationId();
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once for each organization.
  useEffect(() => {
    if (locked) askOnce();
  }, [askOnce, locked, organizationId]);
}

function BillingBar() {
  const held = useHeldBilling();
  if (held?.status === "locked") return <ReadOnlyBar held={held} />;
  if (held?.status === "payment_failed") return <WarningBar held={held} />;
  return null;
}

/**
 * A payment failed, said to everybody. In the first days it shows at each sign-in, and once a day for
 * somebody who stays signed in, as the server says it is due (`noticeDue`), and stays on every page
 * and device until they close it. In the last seven days it can't be closed and counts them down. It stands above the page, in its flow:
 * Bots still run, so nothing is covered and nothing holds the keyboard.
 */
function WarningBar({ held }: { held: HeldBilling }) {
  const { billing, check, organization } = held;
  const personId = useQuery(currentUserQueryOptions()).data?.id;
  const organizationId = useCurrentOrganizationId();
  const reader =
    personId === undefined || organizationId === undefined
      ? null
      : `${personId}:${organizationId}`;
  const closedBy = useSyncExternalStore(
    onBillingNotice,
    billingNoticeClosedBy,
    billingNoticeClosedBy,
  );
  const { mutate: record } = useMutation(
    billingNoticeClosedMutationOptions(queryClient),
  );
  const due = billing.noticeDue;
  useEffect(() => {
    if (!due) forgetClosedBillingNotice();
  }, [due]);

  const closes = warningCloses(billing);
  if (closes && (reader === null || !due || closedBy === reader)) return null;
  const close = () => {
    if (reader === null) return;
    // Gone at once, whether or not the server can be told.
    closeBillingNotice(reader);
    record();
  };
  const words = failedPaymentWords(billing, organization);
  return (
    <Notice
      action={
        billing.canPay ? (
          <PayAction
            billing={billing}
            check={check}
            className={buttonVariants({ size: "default" })}
          >
            {UPDATE_CARD}
          </PayAction>
        ) : null
      }
      icon={
        <IconAlertTriangle
          aria-hidden
          className={cn(
            "mt-0.5 size-5 shrink-0",
            closes ? "text-warning" : "text-destructive",
          )}
        />
      }
      onClose={closes ? close : undefined}
      state="payment_failed"
      said={words.said}
      title={words.title}
      tone={closes ? "warning" : "destructive"}
    >
      <BillingCheckLine check={check} />
    </Notice>
  );
}

/** Locked: why nothing here starts a Bot, on every page, with the way to pay for somebody who can. */
function ReadOnlyBar({ held }: { held: HeldBilling }) {
  const { billing, check, organization } = held;
  const words = lockedWords(billing, organization);
  return (
    <Notice
      action={
        billing.canPay ? (
          <span className="flex flex-wrap items-center gap-2">
            <LockedPay held={held} size="default" />
            {lockReason(billing) === "trial_ended" ? <MoreTime /> : null}
          </span>
        ) : null
      }
      icon={
        <IconLock
          aria-hidden
          className="mt-0.5 size-5 shrink-0 text-destructive"
        />
      }
      said={`${words.why} ${words.todo} ${words.kept}`.trim()}
      state="locked"
      title={words.title}
      tone="destructive"
    >
      {billing.canPay ? <BillingCheckLine check={check} offered /> : null}
    </Notice>
  );
}

function Notice({
  state,
  title,
  said,
  tone,
  icon,
  action,
  onClose,
  children,
}: {
  state: "payment_failed" | "locked";
  title: string;
  said: string;
  tone: "warning" | "destructive";
  icon: ReactNode;
  action: ReactNode;
  onClose?: (() => void) | undefined;
  children?: ReactNode;
}) {
  return (
    <TopBanner
      aria-label="Payment"
      className={cn(
        "flex shrink-0 items-start gap-3 border-b border-border px-4 py-3",
        statusFill[tone],
      )}
      data-billing-bar={state}
      tone={tone}
    >
      {icon}
      {/* The button beside the words where there is room, and under them where there isn't. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-3">
        <div
          className="min-w-0 flex-1 basis-72 [overflow-wrap:anywhere]"
          role="status"
        >
          <p className="font-semibold text-base text-foreground">{title}</p>
          <p className="text-pretty text-foreground text-sm">{said}</p>
        </div>
        {action}
        <div className="basis-full empty:hidden">{children}</div>
      </div>
      {onClose ? (
        <Button
          aria-label="Dismiss"
          onClick={onClose}
          size="icon-sm"
          variant="ghost"
        >
          <IconX />
        </Button>
      ) : null}
    </TopBanner>
  );
}
