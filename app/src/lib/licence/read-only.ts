import { useQuery } from "@tanstack/react-query";
import { showCardNeeded } from "@/lib/plan/card-needed";
import { queryClient } from "@/query-client";
import {
  billingQueryOptions,
  type PaymentStanding,
  paymentStanding,
  standingOf,
} from "./billing";

/*
 * OpenBot is read-only while its plan is locked: everything opens and can be read, searched,
 * downloaded and exported, and whatever would start a Bot is off, says why, and offers the one thing
 * to do. These read the billing state already held (`BillingLayer` asks for it), so a button costs no
 * request, and an answer that never came or failed turns nothing off.
 */

/** What the billing state held now says of a failed payment, drawn again as it changes. */
export function usePaymentStanding(): PaymentStanding {
  // Named query client, as everything drawn inside a conversation. Reads only what is held.
  return standingOf(
    useQuery({ ...billingQueryOptions(), enabled: false }, queryClient).data,
  );
}

/** Whether what starts a Bot is off, for a control that draws itself so. */
export function useReadOnly(): boolean {
  return usePaymentStanding() === "locked";
}

/**
 * Asked in front of what starts a Bot only while OpenBot is read-only, such as making a Bot or a
 * routine: when it is, the dialog that says why opens and the action is not sent. True when it stopped
 * the action. Anything that runs a Bot at once asks `stopIfNeedsCard`, which asks this too.
 */
export function stopIfReadOnly(): boolean {
  if (paymentStanding(queryClient) !== "locked") return false;
  showCardNeeded();
  return true;
}
