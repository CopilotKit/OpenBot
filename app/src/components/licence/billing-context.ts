import { createContext, useContext } from "react";
import type { Billing, BillingStatus } from "@/lib/licence/billing";
import type { BillingCheck } from "./billing-check";

export type HeldBilling = {
  billing: Billing;
  status: BillingStatus;
  /** The organization a plan of its own is for. Not said where the license is the whole OpenBot's. */
  organization: string | undefined;
  /** One for the whole app, so moving to another page never loses a payment being waited for. */
  check: BillingCheck;
};

/** The billing state and its check, from `BillingLayer`. Null where there is none to tell of. */
export const BillingContext = createContext<HeldBilling | null>(null);

export const useHeldBilling = (): HeldBilling | null =>
  useContext(BillingContext);
