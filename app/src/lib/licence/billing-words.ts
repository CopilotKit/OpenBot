import { formatDate } from "@openbot/shared/time-text";
import {
  type Billing,
  billingStatus,
  billingUrlOf,
  type LockReason,
  lockReason,
} from "./billing";
import type { Licence } from "./queries";
import { daysLeftText, endDay } from "./words";

/*
 * The billing state in words, said the same in the bar at the top, on Admin's License page, wherever
 * something is off while OpenBot is read-only, and on a Bot's card.
 */

export const ADD_CARD = "Add a card";
export const UPDATE_CARD = "Update card";
export const KEEP_PLAN = "Keep your plan";
export const OPEN_BILLING = "Open billing";
export const CONNECT_FIRST = "Open managed updates";
/** The button on Managed updates, and the one that leads to it once the plan is paid. */
export const CONNECT = "Connect";
export const MANAGEMENT_PATH = "/admin/management";

/** Why Managed updates offers no Disconnect on this plan. */
export const STAYS_CONNECTED =
  "Managed updates stay connected on the monthly plan, because that's how your license renews.";
/** What to do where the state can't reach this OpenBot, while its key can still connect it. */
export const CONNECT_TO_PAY =
  "Connect managed updates first: that's how a payment reaches this OpenBot.";
/** The same once it is paid. */
export const CONNECT_TO_RENEW =
  "Connect managed updates: that's how your license renews.";
/** The same for a plan that is set to end, which has no renewal to come. */
export const CONNECT_TO_KEEP_UP =
  "Connect managed updates: that's how changes to your plan reach OpenBot.";
/** Once the trial has ended its key connects only a plan that is paid for, so the card comes first. */
export const CARD_THEN_CONNECT = "Add a card, then connect managed updates.";
/** The same on an older trial (`PlanBilling`), whose ended key connects nothing even then. */
export const CARD_THEN_KEY =
  "Add a card, then put in a new key with the steps below.";
/** Once the trial has ended on an OpenBot that hears of the payment by itself. */
export const CARD_TO_GO_ON = "Add a card to keep using OpenBot.";
/** On a trial with no billing state of its own: most hear of the payment, and some keys never do. */
export const KEY_IF_STILL_ENDED =
  "If your trial still shows as ended an hour after you pay, put in a new key with the steps below.";

/** The billing page of the organization the browser has open, where the server gave no address. */
export const BILLING_PAGE_URL =
  "https://dashboard.operations.copilotkit.ai/openbot/billing";

const DAY_MS = 24 * 60 * 60 * 1000;

const time = (value: string | null): number | null => {
  const at = value === null ? Number.NaN : Date.parse(value);
  return Number.isFinite(at) ? at : null;
};

/** A date the server sent, as the exact day; null where there is none. */
export function billingDay(value: string | null): string | null {
  const at = time(value);
  return at === null ? null : endDay(at);
}

/** "12 days left" of the trial at `now`, or null where its end isn't said. */
export function trialLeft(
  billing: Pick<Billing, "trialEndsAt">,
  now: number,
): string | null {
  const endsAt = time(billing.trialEndsAt);
  if (endsAt === null) return null;
  return daysLeftText({
    daysLeft: Math.max(0, Math.floor((endsAt - now) / DAY_MS)),
    ended: endsAt <= now,
  });
}

/** Whether the trial's end has passed at `now`. */
export function trialOver(
  billing: Pick<Billing, "trialEndsAt">,
  now: number,
): boolean {
  const endsAt = time(billing.trialEndsAt);
  return endsAt !== null && endsAt <= now;
}

/** The billing state as the screens read it. */
export type PlanBilling = Billing & {
  /** An older trial, with no billing state of its own, which can be paid for all the same. */
  offered?: boolean;
};

/**
 * Whether paying is followed by a new key put in by hand: an older trial that ended on an OpenBot that isn't
 * connected. CopilotKit connects an ended key only where it is on the monthly plan.
 */
export const paidByNewKey = (billing: PlanBilling, now: number): boolean =>
  billing.offered === true && !billing.connected && trialOver(billing, now);

/**
 * The billing state with what this OpenBot knows of its trial from its key:
 *
 * - Its end, where it never connected: the end and the day it locks come with CopilotKit's answer, and
 *   without them an ended trial read as one that goes on.
 * - A trial with no billing state of its own that can be paid for all the same, which the billing page's
 *   address says: from here on it is as any other trial, and nothing ever locks it.
 */
export function withTrialKey(
  billing: Billing,
  licence: Pick<Licence, "kind" | "expiresAt"> | null | undefined,
): PlanBilling {
  const endsAt = licence?.kind === "trial" ? licence.expiresAt : null;
  if (!endsAt || billing.trialEndsAt !== null) return billing;
  const neverTold = billing.status === "trial" && !billing.connected;
  // Only `none` itself: a status this app doesn't know is not an offer.
  const sold = billing.status === "none" && billingUrlOf(billing) !== null;
  if (!neverTold && !sold) return billing;
  return {
    ...billing,
    status: "trial",
    trialEndsAt: endsAt,
    locksAt: billing.locksAt ?? endsAt,
    ...(sold ? { offered: true } : {}),
  };
}

/**
 * Whether connecting comes before paying: on an OpenBot that isn't connected, while its key still can.
 * Once a trial has ended, or OpenBot is locked, it connects only after somebody has paid, so there the
 * billing page comes first. The server hears of that payment by asking, with no connection to hear it over.
 */
export function connectsFirst(billing: Billing, now: number): boolean {
  const status = billingStatus(billing);
  return (
    !billing.connected &&
    status !== "locked" &&
    !(status === "trial" && trialOver(billing, now))
  );
}

/**
 * Whether connecting is all that is left to do, by the person looking: the plan is paid, and its license
 * renews only once this OpenBot is connected. The server's `connected` is a connection it holds, which an
 * outage or an agent that went quiet doesn't end, so this is never a moment's drop.
 */
export function needsConnecting(
  billing: Billing | null | undefined,
): billing is Billing {
  return (
    billingStatus(billing) === "paid" &&
    billing?.canPay === true &&
    !billing.connected
  );
}

const NEWLY_PAID_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Whether the plan was paid for within the week: long enough to pay on a Friday and connect on Monday. A
 * connection that ended before that is why there is something to press, and no longer something wrong.
 */
export const newlyPaid = (
  billing: Pick<Billing, "status" | "since">,
  now: number,
): boolean =>
  billingStatus(billing) === "paid" &&
  now - Date.parse(billing.since ?? "") < NEWLY_PAID_FOR_MS;

/** Why to connect a plan that is paid. */
export const whyConnect = (billing: Pick<Billing, "locksAt">): string =>
  billing.locksAt === null ? CONNECT_TO_RENEW : CONNECT_TO_KEEP_UP;

/** The bar on a paid plan that isn't connected. */
export const paidNotConnectedSentence = (
  billing: Pick<Billing, "locksAt">,
): string => `Your plan is paid. ${whyConnect(billing)}`;

/** Whether a trial goes on by itself when it ends: a card is on file, so nothing is asked for. */
export function cardOnFile(billing: Pick<Billing, "locksAt">): boolean {
  return billing.locksAt === null;
}

/** "Your OpenBot trial ends on January 14, 2027. 12 days left.", or the day it ended. */
export function trialSentence(
  billing: Pick<Billing, "trialEndsAt">,
  now: number,
): string {
  const day = billingDay(billing.trialEndsAt);
  if (day === null) return "You're on an OpenBot trial.";
  return trialOver(billing, now)
    ? `Your OpenBot trial ended on ${day}.`
    : `Your OpenBot trial ends on ${day}. ${trialLeft(billing, now)}.`;
}

/** "Your card is on file. You're charged from January 14, 2027." */
export function cardOnFileSentence(
  billing: Pick<Billing, "trialEndsAt">,
): string {
  const day = billingDay(billing.trialEndsAt);
  return day === null
    ? "Your card is on file."
    : `Your card is on file. You're charged from ${day}.`;
}

/** Closed until it is due again in the first days, and not at all in the last seven. */
const CLOSES_FROM_DAYS = 7;
export const warningCloses = (billing: Pick<Billing, "daysUntilLock">) =>
  billing.daysUntilLock === null || billing.daysUntilLock >= CLOSES_FROM_DAYS;

const paymentFor = (organization: string | undefined): string =>
  organization ? `The last payment for ${organization}` : "The last payment";

/**
 * The warning after a failed payment, in the same shape for everybody: how long is left, what happened,
 * what to do by when, and what stops if nobody does. The days and the day are said only where the server
 * sent them.
 */
export function failedPaymentWords(
  billing: Pick<Billing, "canPay" | "locksAt" | "daysUntilLock">,
  organization?: string,
): { title: string; said: string } {
  const { canPay, daysUntilLock } = billing;
  const card = canPay ? "your card" : "the card";
  const left =
    daysUntilLock === null
      ? null
      : daysLeftText({ daysLeft: daysUntilLock, ended: false });
  const day = billingDay(billing.locksAt);
  const update = `${canPay ? "Update your card" : "Ask an admin to update the card"}${day ? ` by ${day}` : ""}.`;
  return {
    title: left
      ? `Payment failed. ${left} to update ${card}.`
      : `Payment failed. ${canPay ? "Update your card." : "The card needs updating."}`,
    said: `${paymentFor(organization)} didn't go through. ${update} If nobody does, your Bots stop and OpenBot becomes read-only.`,
  };
}

/** While it is read-only: why, what turns Bots on again, and what still works. */
export function lockedWords(
  billing: Pick<Billing, "canPay" | "lockReason">,
  organization?: string,
): { title: string; why: string; todo: string; kept: string } {
  const words = READ_ONLY_WORDS[lockReason(billing) ?? "unsaid"];
  return {
    title: organization
      ? `OpenBot is read-only for ${organization}`
      : "OpenBot is read-only",
    why: words.why,
    todo: billing.canPay ? words.admin : words.member,
    kept: "Nothing was deleted: you can still read, search and download everything.",
  };
}

const READ_ONLY_WORDS: Record<
  LockReason | "unsaid",
  { why: string; admin: string; member: string }
> = {
  trial_ended: {
    why: "Bots are off because the trial has ended.",
    admin: "Add a card to turn them on again.",
    member: "Ask an admin to add a card.",
  },
  payment_failed: {
    why: "Bots are off because the last payment failed.",
    admin: "Update your card to turn them on again.",
    member: "Ask an admin to update the card.",
  },
  cancelled: {
    why: "Bots are off because the plan has ended.",
    admin: "Start the plan again to turn them on.",
    member: "Ask an admin to start the plan again.",
  },
  unsaid: {
    why: "Bots are off until the plan is paid for.",
    admin: "Open billing to turn them on again.",
    member: "Ask an admin to sort out the payment.",
  },
};

/** The last day a card can be charged, a date with no time: the same day wherever it is read. */
export function cardExpiresDay(
  value: string | null | undefined,
): string | null {
  const at = value ? Date.parse(`${value}T00:00:00Z`) : Number.NaN;
  return Number.isFinite(at)
    ? formatDate(at, {
        day: "numeric",
        month: "long",
        timeZone: "UTC",
        year: "numeric",
      })
    : null;
}

/** The notice to whoever can pay, before the card expires. */
export const cardExpiresSentence = (day: string): string =>
  `Your OpenBot card expires on ${day}. Update it to keep your Bots running.`;

/** The one button while it is read-only, by what it is that is needed. */
export function lockedAction(reason: LockReason | null): string {
  if (reason === "trial_ended") return ADD_CARD;
  if (reason === "payment_failed") return "Update your card";
  if (reason === "cancelled") return "Start the plan again";
  return OPEN_BILLING;
}
