import type { ReactNode } from "react";
import { PageRows } from "@/components/layout/page-shell";
import { buttonVariants } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { type BillingStatus, lockReason } from "@/lib/licence/billing";
import {
  ADD_CARD,
  billingDay,
  CARD_THEN_CONNECT,
  CARD_THEN_KEY,
  CARD_TO_GO_ON,
  CONNECT_TO_PAY,
  cardOnFile,
  cardOnFileSentence,
  connectsFirst,
  KEEP_PLAN,
  KEY_IF_STILL_ENDED,
  lockedAction,
  lockedWords,
  needsConnecting,
  OPEN_BILLING,
  type PlanBilling,
  paidByNewKey,
  trialLeft,
  trialOver,
  UPDATE_CARD,
  whyConnect,
} from "@/lib/licence/billing-words";
import { BillingCheckLine, PayAction, useBillingCheck } from "./billing-check";

type Row = { title: string; description?: string | null; value: string };

/** What there is to do about the card, by where the license stands: the row's words, and its button's. */
function cardRow(
  billing: PlanBilling,
  status: BillingStatus,
  now: number,
): { title: string; description: string; action: string; asks: boolean } {
  const locks = billingDay(billing.locksAt);
  if (status === "trial" && trialOver(billing, now) && !cardOnFile(billing))
    return {
      title: "Card",
      description: billing.offered
        ? `${CARD_TO_GO_ON}${billing.connected ? ` ${KEY_IF_STILL_ENDED}` : ""}`
        : CARD_TO_GO_ON,
      action: ADD_CARD,
      asks: true,
    };
  if (status === "trial" && !cardOnFile(billing))
    return {
      title: "Card",
      // With no billing state of its own, only the billing page can say from when it is charged.
      description: `Add a card to keep your Bots running after the trial.${
        billing.offered
          ? ""
          : ` You're charged from ${billingDay(billing.trialEndsAt) ?? "its end"}.`
      }`,
      action: ADD_CARD,
      asks: true,
    };
  if (status === "trial")
    return {
      title: "Card",
      description: cardOnFileSentence(billing),
      action: UPDATE_CARD,
      asks: false,
    };
  if (status === "payment_failed") {
    const since = billingDay(billing.since);
    return {
      title: "Payment failed",
      description: `${since ? `The payment on ${since}` : "Your last payment"} failed. ${
        locks
          ? `Your Bots stop on ${locks} unless you update your card.`
          : "Update your card to keep your Bots running."
      }`,
      action: UPDATE_CARD,
      asks: true,
    };
  }
  if (status === "locked") {
    const { why, todo } = lockedWords(billing);
    return {
      title: "OpenBot is read-only",
      description: `${why} ${todo}`,
      action: lockedAction(lockReason(billing)),
      asks: true,
    };
  }
  if (locks)
    return {
      title: "Plan",
      description: `Your plan ends on ${locks}, and your Bots stop then.`,
      action: KEEP_PLAN,
      asks: true,
    };
  return {
    title: "Billing",
    description: "Update your card or change your plan.",
    action: OPEN_BILLING,
    asks: false,
  };
}

/** What the card's row says: on an OpenBot that isn't connected, what has to come first. */
function cardSays(
  billing: PlanBilling,
  now: number,
  otherwise: string,
): string {
  if (billing.connected) return otherwise;
  if (paidByNewKey(billing, now)) return CARD_THEN_KEY;
  if (!connectsFirst(billing, now)) return CARD_THEN_CONNECT;
  return needsConnecting(billing) ? whyConnect(billing) : CONNECT_TO_PAY;
}

/**
 * The License page's rows for a license with a billing state, for somebody who can pay: what it is, the
 * trial's end and the days left, the one thing to do about the card, and on a trial, asking for more time.
 */
export function PlanRows({
  billing,
  moreTime,
  now,
  status,
}: {
  billing: PlanBilling;
  /** Asking for more time, where it can be: for a trial alone. */
  moreTime: ReactNode;
  now: number;
  status: BillingStatus;
}) {
  const check = useBillingCheck();
  const trial = status === "trial";
  const ends = trial ? billingDay(billing.trialEndsAt) : null;
  const over = trial && trialOver(billing, now);
  const rows: Row[] = [
    { title: "License", value: trial ? "Trial" : "Monthly plan" },
    ...(ends
      ? [
          {
            title: over ? "Trial ended on" : "Trial ends on",
            description: over ? null : trialLeft(billing, now),
            value: ends,
          },
        ]
      : []),
  ];
  const card = cardRow(billing, status, now);
  return (
    <PageRows>
      {rows.map((row, index) => (
        <div key={row.title}>
          {index === 0 ? null : <Separator />}
          <Item size="sm">
            <ItemContent>
              <ItemTitle>{row.title}</ItemTitle>
              {row.description ? (
                <ItemDescription>{row.description}</ItemDescription>
              ) : null}
            </ItemContent>
            <ItemActions>
              <span className="text-muted-foreground text-sm">{row.value}</span>
            </ItemActions>
          </Item>
        </div>
      ))}
      <div>
        <Separator />
        <Item size="sm">
          <ItemContent>
            <ItemTitle>{card.title}</ItemTitle>
            <ItemDescription className="line-clamp-none">
              {cardSays(billing, now, card.description)}
            </ItemDescription>
            <BillingCheckLine check={check} />
          </ItemContent>
          <ItemActions>
            <PayAction
              billing={billing}
              check={check}
              className={buttonVariants({
                size: "sm",
                variant: card.asks ? "default" : "outline",
              })}
            >
              {card.action}
            </PayAction>
          </ItemActions>
        </Item>
      </div>
      {trial ? moreTime : null}
    </PageRows>
  );
}
