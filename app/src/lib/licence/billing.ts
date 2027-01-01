import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { getBilling } from "@/lib/api/generated/licence/licence";
import type { Billing } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { KEPT_WHILE_OPEN } from "@/lib/route-data";
import { licenceKeys } from "./queries";

/**
 * The billing state of the plan an organization is on (`getBilling`), for everybody in it: on a trial,
 * paid, behind on a payment, or locked until somebody pays. The plan is the license an OpenBot a company
 * runs itself works under, or an organization's own. One with no billing state (`none`) has nothing here
 * to show, and every screen is as it is without this. `useBilling` (./use-billing.ts) asks for it.
 */
export type { Billing };

export type BillingStatus =
  | "none"
  | "trial"
  | "paid"
  | "payment_failed"
  | "locked";
export type LockReason = "trial_ended" | "payment_failed" | "cancelled";

const STATUSES: readonly string[] = [
  "none",
  "trial",
  "paid",
  "payment_failed",
  "locked",
] satisfies readonly BillingStatus[];
const LOCK_REASONS: readonly string[] = [
  "trial_ended",
  "payment_failed",
  "cancelled",
] satisfies readonly LockReason[];

/** Under the license's own key, so what reads the license again (connecting, disconnecting) reads this too. */
export const billingKey = [...licenceKeys.all, "billing"] as const;

/** A status this app doesn't know is nothing to show, as the API says: never a lock it made up. */
export function billingStatus(
  billing: Pick<Billing, "status"> | null | undefined,
): BillingStatus {
  const status = billing?.status;
  return status !== undefined && STATUSES.includes(status)
    ? (status as BillingStatus)
    : "none";
}

/** Why it is locked, or null for a reason that isn't said or isn't known here. */
export function lockReason(
  billing: Pick<Billing, "lockReason">,
): LockReason | null {
  return billing.lockReason !== null &&
    LOCK_REASONS.includes(billing.lockReason)
    ? (billing.lockReason as LockReason)
    : null;
}

/** What a failed payment means for what starts a Bot. */
export type PaymentStanding =
  /** Nothing stops for it. The state of everything not known: not read yet, failed, or a new word. */
  | "runs"
  /** The plan is locked: OpenBot is read-only. */
  | "locked"
  /** The server can't tell here whether a failed payment stops Bots: the plan alone decides. */
  | "unsaid";

/**
 * A failed payment stops people only where the billing state says `locked`. `none` with
 * `cardExpiresOn`, null included, means runs go ahead. Without that field the server can't tell, and
 * an older one has no such address at all (null).
 */
export function standingOf(
  billing: Pick<Billing, "status" | "cardExpiresOn"> | null | undefined,
): PaymentStanding {
  if (billing === undefined) return "runs";
  if (billing === null) return "unsaid";
  if (billingStatus(billing) === "locked") return "locked";
  return billing.status === "none" && billing.cardExpiresOn === undefined
    ? "unsaid"
    : "runs";
}

/** The same of the answer held now, for a press. */
export const paymentStanding = (queryClient: QueryClient): PaymentStanding =>
  standingOf(queryClient.getQueryData<Billing | null>(billingKey));

/** The later of two states, by when each was true: an answer can be older than the one already held. */
export function newerBilling(
  held: Billing | null | undefined,
  answer: Billing,
): Billing {
  if (!held?.asOf || !answer.asOf) return answer;
  return Date.parse(answer.asOf) < Date.parse(held.asOf) ? held : answer;
}

const MINUTE = 60 * 1000;

/** Null from a server that turns out to have no such address. */
export function billingQueryOptions() {
  return queryOptions({
    queryKey: billingKey,
    queryFn: async ({ client, signal }): Promise<Billing | null> => {
      try {
        const answer = await getBilling(organizationId(), {
          signal,
          fallback: "Couldn't load this OpenBot's billing state.",
        });
        return newerBilling(
          client.getQueryData<Billing | null>(billingKey),
          answer,
        );
      } catch (error) {
        if (error instanceof ClientError && error.status === 404) return null;
        throw error;
      }
    },
    staleTime: 5 * MINUTE,
    // The sign-in gate waits for the first answer (`firstBillingAnswer`), so it is never dropped and waited for again.
    gcTime: KEPT_WHILE_OPEN,
    /*
     * The state changes on a clock and at a payment, neither of which the server sends a hint for. While
     * locked, once a minute, so OpenBot opens again by itself once it is paid, whoever paid. No slower than
     * that: these reads are how the server knows somebody has OpenBot open while it is locked, and it then asks about
     * the payment each minute, or about every two where it isn't connected. Three minutes without one and an
     * unconnected server asks about once an hour. Paid and not connected, each minute too for whoever is
     * asked to connect it, so that is gone once another admin has. Behind on a payment, often enough that the
     * notice goes soon after. Otherwise as the license is read.
     */
    refetchInterval: ({ state }) => {
      const status = billingStatus(state.data);
      if (status === "locked") return MINUTE;
      if (status === "paid" && state.data?.canPay && !state.data.connected)
        return MINUTE;
      return status === "payment_failed" ? 5 * MINUTE : 60 * MINUTE;
    },
    refetchOnWindowFocus: ({ state }) =>
      billingStatus(state.data) === "locked" ? "always" : true,
  });
}

/** The longest the app's first paint waits for the billing state, as long as it waits for the shortened tool names. */
const FIRST_ANSWER_WITHIN_MS = 3_000;

/**
 * Wait for the first billing answer, so a locked OpenBot is read-only from the first thing drawn and
 * nothing is taken away from under somebody a moment later.
 *
 * Only where the server says the company has a license of its own, only once, and no longer than `withinMs`:
 * an answer that is slow or fails holds nobody out. The app opens, `BillingLayer` goes on asking, and what
 * would start a Bot is refused by the server either way.
 */
export async function firstBillingAnswer(
  queryClient: QueryClient,
  withinMs = FIRST_ANSWER_WITHIN_MS,
): Promise<void> {
  const capabilities = await queryClient
    .ensureQueryData(deploymentCapabilitiesQueryOptions())
    .catch(() => undefined);
  if (capabilities?.licenceStatus !== true) return;
  // Asked already, answered or not: a move inside the app never waits for it.
  if (queryClient.getQueryState(billingKey) === undefined) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      // Asked once: the app waits on it, and the gate on the page asks again after a failure.
      queryClient.prefetchQuery({ ...billingQueryOptions(), retry: false }),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, withinMs);
      }),
    ]);
    clearTimeout(timer);
  }
}

/** Read it again now: something was refused for want of a payment. */
export function readBillingAgain(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: billingKey });
}

/** The billing page, where the server gave one that a browser can open. */
export function billingUrlOf(billing: Billing): string | null {
  if (!billing.canPay || !billing.billingUrl) return null;
  try {
    const { protocol, href } = new URL(billing.billingUrl);
    return protocol === "https:" || protocol === "http:" ? href : null;
  } catch {
    return null;
  }
}
