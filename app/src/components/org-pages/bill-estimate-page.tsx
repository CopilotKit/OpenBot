import { Navigate } from "@tanstack/react-router";
import { IconCreditCard, IconExternalLink } from "@/components/icons";
import { PageEmpty, PageShell } from "@/components/layout/page-shell";
import { useRedesignAnswer } from "@/lib/deployment/queries";
import type { PlanStatus, SeatPrice } from "@/lib/plan/queries";
import { usePlan, useSeatPrice } from "@/lib/plan/queries";
import { money, PRICING_URL, SEE_PRICING } from "@/lib/plan/words";

/** The page's name as the design gives it: an estimate before the plan starts, a breakdown after. */
export function estimateTitle(plan: PlanStatus): string {
  return plan.status === "free" ||
    plan.status === "trialing" ||
    plan.status === "none"
    ? "Estimate your bill"
    : "Price breakdown";
}

/**
 * ESTIMATE YOUR BILL, in the new design (the design's `pricing`, prototype 17268), opened from
 * Billing: what the organization's plan costs a month, as the server prices it now.
 *
 * Only the server's own numbers (the plan's price: its seats, what they cost a month, and what one
 * more adds), shown as they are: nothing is worked out from another, no price lives in the app, and
 * nothing is typed in to try. Where the server shows no price there is none here, and the pricing
 * page is a press away.
 */
export function BillEstimatePage() {
  const redesign = useRedesignAnswer();
  const plan = usePlan();
  const price = useSeatPrice(plan);
  // Decided on the server's answer, never before it is in (`useRedesignAnswer`).
  if (redesign === undefined) return null;
  if (!redesign) return <Navigate replace to="/settings/organization" />;
  if (plan === undefined || price === undefined) return null;
  const title = estimateTitle(plan);
  const pricing = (
    <a
      className="org-link"
      href={PRICING_URL}
      rel="noopener noreferrer"
      target="_blank"
    >
      {SEE_PRICING}
      <IconExternalLink aria-hidden className="size-3.5" />
    </a>
  );
  return (
    <PageShell phoneTitle={title} title={title}>
      {price === null ? (
        <PageEmpty icon={IconCreditCard} title="No price to show">
          Your organization's plan has no price to show here. {pricing}
        </PageEmpty>
      ) : (
        <>
          <p className="org-estimate-lead">
            What your plan costs each month, as it stands today. Every member
            and every open invitation is a seat.
          </p>
          <PriceBreakdown price={price} />
          <p className="org-estimate-note">{ESTIMATE_NOTE}</p>
          {pricing}
        </>
      )}
    </PageShell>
  );
}

/** Under the breakdown, on the page and on get_plan_price's card. */
export const ESTIMATE_NOTE =
  "In US dollars, before tax. An estimate doesn't change your organization or your bill.";

/**
 * The server's three numbers as the design's `priceBreakdown`: the seats and what they cost, what
 * one more adds, and the month's total. Shared with get_plan_price's card, so the two read the same.
 */
export function PriceBreakdown({ price }: { price: SeatPrice }) {
  return (
    <dl className="org-price" data-slot="price-breakdown">
      <div>
        <dt>
          {price.seats === 1
            ? "1 seat"
            : `${price.seats.toLocaleString()} seats`}
        </dt>
        <dd>{money(price.monthlyCents)}</dd>
      </div>
      <div>
        <dt>One more seat</dt>
        <dd>{`+${money(price.nextSeatCents)}`}</dd>
      </div>
      <div data-total="">
        <dt>Estimated monthly total</dt>
        <dd>{money(price.monthlyCents)}</dd>
      </div>
    </dl>
  );
}
