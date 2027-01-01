import { Link, Navigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import {
  IconArrowRight,
  IconChevronDown,
  IconCreditCard,
  IconExternalLink,
} from "@/components/icons";
import { PageEmpty, PageShell } from "@/components/layout/page-shell";
import { buttonVariants } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { useRedesignAnswer } from "@/lib/deployment/queries";
import { useOrganizationChoices } from "@/lib/organizations/queries";
import { addSeatAddress } from "@/lib/organizations/seat";
import {
  estimateSeats,
  MOST_SEATS,
  type SeatEstimate,
  type SeatRates,
  seatsTyped,
} from "@/lib/plan/estimate";
import type { PlanStatus, SeatPrice } from "@/lib/plan/queries";
import { usePlan, useShownSeatPrice } from "@/lib/plan/queries";
import { cardAction, money, PRICING_URL, SEE_PRICING } from "@/lib/plan/words";
import { cn } from "@/lib/utils";

/** The page's name as the design gives it: an estimate before the plan starts, a breakdown after. */
export function estimateTitle(plan: PlanStatus): string {
  return beforePlan(plan) ? "Estimate your bill" : "Price breakdown";
}

/** Whether the paid plan hasn't started yet. */
export function beforePlan(plan: PlanStatus): boolean {
  return (
    plan.status === "free" ||
    plan.status === "trialing" ||
    plan.status === "none"
  );
}

/** The design's "Upgrade to Team", in OpenBot's words: the card, before the plan starts. */
export const SET_UP_BILLING = "Set up billing";

/**
 * Where the design's upgrade goes before the plan starts: the payment page that saves the card,
 * the one Billing's Add a card opens (`addCardUrl` where Bots already wait for it, else
 * `billingUrl`). Null once a card is saved, when the plan starts by itself, and where the server
 * gives neither.
 */
export function upgradeAddress(plan: PlanStatus): string | null {
  if (!beforePlan(plan) || plan.cardOnFile) return null;
  return (
    plan.addCardUrl ??
    (plan.billingUrl ? addSeatAddress(plan.billingUrl) : null)
  );
}

/**
 * ESTIMATE YOUR BILL, in the new design (the design's `pricing` and `accountBill`, prototype 17268),
 * opened from Billing: what the organization's plan costs a month, as the server prices it.
 *
 * Where the server sends its price list (`rates`), the seats are a field, filled with the seats the
 * organization has now, and the breakdown under it prices whatever is typed, band by band, with what
 * one more seat adds and the month's total; "All seat rates" lists the bands. Every amount is the
 * server's, multiplied and added (lib/plan/estimate.ts): no price lives in the app. The design's
 * model spend field and usage fee are left out: OpenBot Cloud charges no fee on model spend.
 *
 * Without the list (an older server), the server's own three numbers as they are. Where the server
 * shows no price there is none here, and the pricing page is a press away.
 *
 * Before the plan starts, an owner or an admin gets the design's action bar: the card (the same
 * payment page Billing opens) and Back to billing.
 */
export function BillEstimatePage() {
  const redesign = useRedesignAnswer();
  const plan = usePlan();
  // Shown before there is a payment page too; paying (`upgradeAddress`) still needs one.
  const price = useShownSeatPrice(plan);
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
  if (price === null)
    return (
      <PageShell phoneTitle={title} title={title}>
        <PageEmpty icon={IconCreditCard} title="No price to show">
          Your organization's plan has no price to show here. {pricing}
        </PageEmpty>
      </PageShell>
    );
  return (
    <PageShell phoneTitle={title} title={title}>
      {price.rates ? (
        <>
          <SeatCalculator plan={plan} price={price} rates={price.rates} />
          {pricing}
        </>
      ) : (
        <>
          <p className="org-estimate-lead">
            What your plan costs each month, as it stands today. Every member
            and every open invitation is a seat.
          </p>
          <PriceBreakdown price={price} />
          <EstimateActions plan={plan} />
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
        <dt>{seatsWord(price.seats)}</dt>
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

function seatsWord(seats: number): string {
  return seats === 1 ? "1 seat" : `${seats.toLocaleString()} seats`;
}

/** "$15.00": the calculator's amounts, always to the cent, as the design's are. */
const cents = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const toCents = (amount: number) => cents.format(amount / 100);

/**
 * The design's calculator (`estimateInput`, `#estimateOutput`, `bandList`): the seats as a field,
 * what they come to by the server's price list, and the list itself.
 */
function SeatCalculator({
  plan,
  price,
  rates,
}: {
  plan: PlanStatus;
  price: SeatPrice;
  rates: SeatRates;
}) {
  const id = useId();
  const field = `${id}-seats`;
  const [typed, setTyped] = useState(() => String(Math.max(1, price.seats)));
  const seats = seatsTyped(typed);
  const last = rates.lastListedSeat.toLocaleString();
  return (
    <>
      <p className="org-estimate-lead">
        See what your plan costs for any number of seats. Every member and every
        open invitation is a seat.
      </p>
      {/* `org-sized`: the pane's width steps the fields down to one a row, as the design's container does. */}
      <div className="org-estimate-fields org-sized">
        <Field data-invalid={seats === null ? true : undefined}>
          <FieldLabel htmlFor={field}>Seats</FieldLabel>
          <Input
            aria-invalid={seats === null ? true : undefined}
            id={field}
            inputMode="numeric"
            max={MOST_SEATS}
            min={1}
            onChange={(event) => setTyped(event.target.value)}
            step={1}
            type="number"
            value={typed}
          />
          {seats === null ? (
            <FieldError>{`Enter a whole number of seats from 1 to ${MOST_SEATS.toLocaleString()}.`}</FieldError>
          ) : null}
        </Field>
      </div>
      <div aria-live="polite" className="org-estimate-live">
        {seats === null ? null : (
          <SeatBreakdown estimate={estimateSeats(rates, seats)} rates={rates} />
        )}
      </div>
      <p className="org-estimate-note">
        {`Each seat costs its band's price. Past ${last} seats, you pay for ${last} until you agree a price with sales.`}
      </p>
      <details className="org-more" data-slot="seat-rates">
        <summary>
          All seat rates
          <IconChevronDown aria-hidden />
        </summary>
        <dl>
          {rates.bands.map((band) => (
            <div data-rate key={band.fromSeat}>
              <dt>{`${band.fromSeat.toLocaleString()}–${band.toSeat.toLocaleString()}`}</dt>
              <dd>{`${toCents(band.centsPerSeat)} per seat`}</dd>
            </div>
          ))}
        </dl>
      </details>
      <EstimateActions plan={plan} />
      <p className="org-estimate-note">{ESTIMATE_NOTE}</p>
    </>
  );
}

/** The estimate's lines: each band's seats at its price, one more seat, and the month's total. */
function SeatBreakdown({
  estimate,
  rates,
}: {
  estimate: SeatEstimate;
  rates: SeatRates;
}) {
  const past = estimate.seats - estimate.charged;
  return (
    <dl className="org-price" data-slot="price-breakdown" data-estimate="">
      {estimate.lines.map((line, at) => (
        <div data-band={at} key={rates.bands[at]?.fromSeat ?? at}>
          <dt>{`${seatsWord(line.seats)} × ${toCents(line.centsPerSeat)}`}</dt>
          <dd>{toCents(line.cents)}</dd>
        </div>
      ))}
      {past > 0 ? (
        <div data-past-list="">
          <dt>{`${seatsWord(past)} past ${rates.lastListedSeat.toLocaleString()}`}</dt>
          <dd>{toCents(0)}</dd>
        </div>
      ) : null}
      <div>
        <dt>One more seat</dt>
        <dd>{`+${toCents(estimate.nextSeatCents)}`}</dd>
      </div>
      <div data-total="">
        <dt>Estimated monthly total</dt>
        <dd>{toCents(estimate.totalCents)}</dd>
      </div>
    </dl>
  );
}

/**
 * The design's action bar, before the plan starts, for an owner or an admin: the card, on the same
 * payment page Billing opens for it, and Back to billing. Once a card is saved the plan starts by
 * itself, so only Back to billing is left.
 */
function EstimateActions({ plan }: { plan: PlanStatus }) {
  const choices = useOrganizationChoices();
  const organization = choices?.organizations.find(
    (one) => one.id === choices.currentId,
  );
  if (!organization || !isOrganizationAdmin(organization.role)) return null;
  if (!beforePlan(plan)) return null;
  const card = upgradeAddress(plan);
  return (
    <div className="org-actions" data-slot="estimate-actions">
      {card ? (
        <a className={cn(buttonVariants({ variant: "default" }))} href={card}>
          {plan.addCardUrl ? cardAction(plan) : SET_UP_BILLING}
          <IconArrowRight aria-hidden />
        </a>
      ) : null}
      <Link
        className={cn(buttonVariants({ variant: "ghost" }))}
        to="/settings/billing"
      >
        Back to billing
      </Link>
    </div>
  );
}
