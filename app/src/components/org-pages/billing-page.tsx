import { useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "@tanstack/react-router";
import { useState } from "react";
import { OpenBotLogo } from "@/components/edition/openbot-logo";
import {
  IconAnalytics,
  IconArrowRight,
  IconChevronRight,
  IconCoins,
  IconCreditCard,
  IconExternalLink,
  IconOrganization,
  IconReceipt,
  IconUserCog,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { KeepPlanButton } from "@/components/plan/keep-plan-button";
import { SettingsLinkRow } from "@/components/settings/settings-link-row";
import { buttonVariants } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  deploymentCapabilitiesQueryOptions,
  useRedesignAnswer,
} from "@/lib/deployment/queries";
import { useOrganizationChoices } from "@/lib/organizations/queries";
import { addSeatAddress } from "@/lib/organizations/seat";
import { adminsToAsk, askHref } from "@/lib/plan/people";
import {
  organizationNeedsCard,
  type PlanStatus,
  planEnding,
  type SeatPrice,
  usePlan,
  useShownSeatPrice,
} from "@/lib/plan/queries";
import {
  ADDRESS_NEEDED,
  BILLING_DETAILS_ROW,
  CONTACT_SALES,
  cardAction,
  cardRowWords,
  INVOICES_ROW,
  noPaymentPage,
  PRICING_URL,
  planPriceLine,
  planSummary,
  pricingRow,
  SEE_PRICING,
} from "@/lib/plan/words";
import { cn } from "@/lib/utils";
import {
  beforePlan,
  estimateTitle,
  SET_UP_BILLING,
  upgradeAddress,
} from "./bill-estimate-page";

/**
 * BILLING, in the new design: where the organization stands on its plan, on a page of its own in
 * Settings (the design's `overview`, prototype 17247). The usage buttons on the rail and Home open it.
 *
 * At the top, the plan, where OpenBot runs, and its figure: on the free trial the person's own Bot
 * runs used out of their allowance (`freeRunsUsed` of `freeRunsLimit`, the count the server bills
 * by), as a meter, with the runs left and View usage; on the plan, what it costs a month where the
 * server says. The gauge beside it lights a ray for every eightieth of the allowance used.
 *
 * An owner or an admin then has the plan's one action (add or update the card, keep a canceled
 * plan, or cancel it), Estimate your bill where the server prices the plan (the pricing page where it
 * doesn't), and the payment rows: the card, the billing address while it is missing, and the
 * invoices. Every payment step happens on the payment company's own page (`billingUrl`,
 * `addCardUrl`): OpenBot draws no card form. A member sees who manages the plan, their own usage,
 * and the estimate where the server prices the plan for them.
 *
 * The new design only: with it off, the plan stays on the Organization page, and this address goes
 * there.
 */
export function BillingPage() {
  const redesign = useRedesignAnswer();
  const choices = useOrganizationChoices();
  const organization = choices?.organizations.find(
    (one) => one.id === choices.currentId,
  );
  const plan = usePlan();
  // Decided on the server's answer, never before it is in (`useRedesignAnswer`).
  if (redesign === undefined) return null;
  if (!redesign) return <Navigate replace to="/settings/organization" />;
  if (!organization) return null;
  const admin = isOrganizationAdmin(organization.role);
  return (
    <PageShell phoneTitle="Billing" title="Billing">
      {/* The pane's width steps the hero and the plan row down, as the design's container does. */}
      <div className="org-sized">
        {plan === undefined ? null : !plan.required ||
          plan.status === "not_required" ? (
          <PageEmpty icon={IconCreditCard} title="No plan needed">
            Bots here run without a plan, so there is nothing to pay.
          </PageEmpty>
        ) : (
          <>
            <BillHero plan={plan} />
            {admin ? (
              <AdminBilling plan={plan} />
            ) : (
              <MemberBilling organizationName={organization.name} plan={plan} />
            )}
          </>
        )}
      </div>
    </PageShell>
  );
}

/** "Free trial" while the person's free runs last, or the plan's own standing after that. */
function planName(plan: PlanStatus): string {
  return plan.status === "free" || plan.status === "trialing"
    ? "Free trial"
    : "OpenBot plan";
}

/** The trial's count, where the server sends it. */
function trialCount(plan: PlanStatus): { used: number; limit: number } | null {
  return typeof plan.freeRunsUsed === "number" &&
    typeof plan.freeRunsLimit === "number"
    ? { used: plan.freeRunsUsed, limit: plan.freeRunsLimit }
    : null;
}

/** "$30", or "$30.50" where there are cents. */
const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  trailingZeroDisplay: "stripIfInteger",
} as Intl.NumberFormatOptions);

function BillHero({ plan }: { plan: PlanStatus }) {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const hosted = capabilities?.hostedSignIn === true;
  const price = useShownSeatPrice(plan);
  const trial = trialCount(plan);
  // Used up, the server sends only the allowance: every ray lit.
  const share = trial
    ? trial.limit > 0
      ? trial.used / trial.limit
      : 0
    : plan.freeRunsAllowance
      ? 1
      : plan.status === "active"
        ? 1
        : 0;
  const left = trial ? Math.max(0, trial.limit - trial.used) : null;
  return (
    <div className="org-bill-hero" data-slot="bill-hero">
      <div>
        <div className="org-plan-cap">
          {planName(plan)}
          <i aria-hidden />
          <span>{hosted ? "OpenBot Cloud" : "Self-hosted"}</span>
        </div>
        {trial ? (
          // biome-ignore lint/a11y/useSemanticElements: the design draws the count as big type, not <meter>'s bar; the role carries it to a screen reader.
          <div
            aria-label="Trial runs used"
            aria-valuemax={trial.limit}
            aria-valuemin={0}
            aria-valuenow={trial.used}
            aria-valuetext={`${trial.used.toLocaleString()} of ${trial.limit.toLocaleString()} runs used`}
            className="org-big-metric"
            role="meter"
          >
            <span>{trial.used.toLocaleString()}</span>
            <span>/ {trial.limit.toLocaleString()} runs</span>
          </div>
        ) : plan.status === "active" && price ? (
          <div className="org-big-metric">
            <span>{money.format(price.monthlyCents / 100)}</span>
            <span>/ month</span>
          </div>
        ) : null}
        <div className="org-bill-sub">
          <span>
            {left !== null
              ? left === 1
                ? "1 run left"
                : `${left.toLocaleString()} runs left`
              : planSummary(plan)}
          </span>
          <Link className="org-link" to="/settings/usage">
            View usage
          </Link>
        </div>
      </div>
      <RunGauge share={share} />
    </div>
  );
}

/**
 * The design's run gauge (`runGauge`, prototype 17238): 80 rays round the OpenBot mark, every fifth
 * one longer, lit from the top in a sweep from blue to violet up to the share used. A picture: the
 * meter beside it says the numbers.
 */
function RunGauge({ share }: { share: number }) {
  const lit = Math.round(Math.min(1, Math.max(0, share)) * 80);
  return (
    <div aria-hidden className="org-gauge" data-lit={lit}>
      <svg
        aria-hidden="true"
        fill="none"
        strokeLinecap="round"
        strokeWidth="2.25"
        viewBox="0 0 120 120"
      >
        {Array.from({ length: 80 }, (_, index) => {
          const on = index < lit;
          return (
            <path
              d={`M60 4v${index % 5 === 0 ? 12 : 9}`}
              data-lit={on}
              // biome-ignore lint/suspicious/noArrayIndexKey: the rays are a fixed dial of 80.
              key={index}
              // The design's sweep (prototype 17243): no token carries it.
              stroke={
                on
                  ? `hsl(${200 + index * 1.12} 86% ${index < 10 ? 51 : 65}%)`
                  : undefined
              }
              transform={`rotate(${index * 4.5} 60 60)`}
            />
          );
        })}
      </svg>
      <span>
        <OpenBotLogo />
      </span>
    </div>
  );
}

/**
 * The plan's row and the payment rows, for an owner or an admin (`planOptions`, `paymentRows`).
 * The plan's one action is the one the plan needs: the card where Bots wait for it, Keep plan for a
 * canceled one, Cancel plan for a running one.
 */
function AdminBilling({ plan }: { plan: PlanStatus }) {
  const price = useShownSeatPrice(plan);
  const [noPage] = useState(() => noPaymentPage(window.location.search));
  const ending = planEnding(plan);
  const upgrade = upgradeAddress(plan);
  const action =
    organizationNeedsCard(plan) && plan.addCardUrl ? (
      <a
        className={cn(buttonVariants({ variant: "default" }))}
        href={plan.addCardUrl}
      >
        {cardAction(plan)}
      </a>
    ) : upgrade ? (
      // The design's "Upgrade to Team" on the trial: the same payment page Add a card opens.
      <a className={cn(buttonVariants({ variant: "default" }))} href={upgrade}>
        {SET_UP_BILLING}
        <IconArrowRight aria-hidden />
      </a>
    ) : ending === "keep" ? (
      <KeepPlanButton />
    ) : ending === "cancel" ? (
      <Link
        className={cn(buttonVariants({ variant: "outline" }))}
        to="/settings/organization/cancel-plan"
      >
        Cancel plan
      </Link>
    ) : null;
  return (
    <>
      <div className="org-plan-options" data-slot="plan-options">
        <div>
          <strong>{planSummary(plan)}</strong>
          <span>
            {beforePlan(plan) ? planPriceLine(plan, price) : pricingRow(plan)}
          </span>
        </div>
        {action ? <div className="org-plan-action">{action}</div> : null}
        {/* The design's `priceLink`: the server's price where it gives one, else the pricing page. */}
        {price ? (
          <Link className="org-link" to="/settings/billing/estimate">
            {estimateTitle(plan)}
          </Link>
        ) : (
          <a
            className="org-link"
            href={PRICING_URL}
            rel="noopener noreferrer"
            target="_blank"
          >
            {SEE_PRICING}
            <IconExternalLink aria-hidden className="size-3.5" />
          </a>
        )}
      </div>
      {noPage ? (
        <p
          className={cn(
            "mb-4 text-sm",
            noPage.contactSales ? "text-foreground" : "org-danger",
          )}
          role="alert"
        >
          {noPage.said}
          {noPage.contactSales ? (
            <>
              {" "}
              <a className="underline" href={CONTACT_SALES.href}>
                {CONTACT_SALES.label}
              </a>
            </>
          ) : null}
        </p>
      ) : null}
      <PageSection className="org-payment" title="Payment">
        <PageRows>
          <PaymentMethodRow plan={plan} price={price} />
          {plan.billingUrl ? (
            <>
              <Separator />
              <BillingDetailsRow
                billingUrl={plan.billingUrl}
                needed={plan.billingAddressNeeded === true}
              />
            </>
          ) : null}
          <Separator />
          <SettingsLinkRow
            description={INVOICES_ROW}
            icon={IconReceipt}
            link={{ to: "/settings/organization/invoices" }}
            title="Invoices"
          />
        </PageRows>
      </PageSection>
    </>
  );
}

/**
 * The card: what a saved card does, and the payment company's page to add or change it. Where Bots
 * already wait for the card the plan's own button adds it, so this row says so and offers nothing
 * twice.
 */
function PaymentMethodRow({
  plan,
  price,
}: {
  plan: PlanStatus;
  price: SeatPrice | null | undefined;
}) {
  const card =
    plan.billingUrl && !plan.addCardUrl ? cardRowWords(plan, price) : null;
  return (
    <Item data-row="payment-method" size="sm">
      <ItemMedia variant="icon">
        <IconCreditCard />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle>Payment method</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {card
            ? card.said
            : plan.cardOnFile
              ? "A card is saved."
              : "No card on file"}
        </ItemDescription>
      </ItemContent>
      {card && plan.billingUrl ? (
        <ItemActions className="max-sm:basis-full">
          <a
            className={cn(buttonVariants({ variant: "outline" }))}
            href={addSeatAddress(plan.billingUrl)}
          >
            {card.action}
          </a>
        </ItemActions>
      ) : null}
    </Item>
  );
}

/**
 * Billing details (the design's `billingInfo` row): the billing address and the email invoices go
 * to, kept on the payment company's page (`billingUrl`), which the row opens. OpenBot isn't told the
 * email, so the row names what is there and shows none. While the server says the address is
 * missing (`billingAddressNeeded`), the row says so and offers Add address; nothing stops for it.
 */
function BillingDetailsRow({
  billingUrl,
  needed,
}: {
  billingUrl: string;
  needed: boolean;
}) {
  const href = addSeatAddress(billingUrl);
  const media = (
    <ItemMedia variant="icon">
      <IconOrganization />
    </ItemMedia>
  );
  if (needed)
    return (
      <Item data-row="billing-details" size="sm">
        {media}
        <ItemContent className="min-w-0">
          <ItemTitle>Billing details</ItemTitle>
          <ItemDescription className="line-clamp-none">
            {ADDRESS_NEEDED.said}
          </ItemDescription>
        </ItemContent>
        <ItemActions className="max-sm:basis-full">
          <a className={cn(buttonVariants({ variant: "outline" }))} href={href}>
            {ADDRESS_NEEDED.action}
          </a>
        </ItemActions>
      </Item>
    );
  return (
    <Item data-row="billing-details" render={<a href={href} />} size="sm">
      {media}
      <ItemContent className="min-w-0">
        <ItemTitle>Billing details</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {BILLING_DETAILS_ROW}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight
          aria-hidden
          className="size-4 text-muted-foreground"
        />
      </ItemActions>
    </Item>
  );
}

/**
 * A member's Billing: who manages the plan, a way to write to them where the server names them
 * (`admins`, sent while the member's runs wait on the card), their own usage, and what the plan
 * costs: Estimate your bill where the server prices it, the pricing page where it doesn't.
 */
function MemberBilling({
  organizationName,
  plan,
}: {
  organizationName: string;
  plan: PlanStatus;
}) {
  const ask = adminsToAsk(plan)[0];
  // The design's "Estimate your bill" row, where the server prices the plan for a member too.
  const price = useShownSeatPrice(plan);
  return (
    <>
      <PageSection className="mt-6">
        <PageRows>
          <Item data-row="managed-by" size="sm">
            <ItemMedia variant="icon">
              <IconUserCog />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="[overflow-wrap:anywhere]">
                Managed by {organizationName}
              </ItemTitle>
              <ItemDescription className="line-clamp-none">
                Only an owner or an admin changes the plan.
              </ItemDescription>
            </ItemContent>
            {ask ? (
              <ItemActions className="max-sm:basis-full">
                <a
                  className={cn(buttonVariants({ variant: "outline" }))}
                  href={askHref(ask, plan)}
                >
                  Ask an admin
                </a>
              </ItemActions>
            ) : null}
          </Item>
        </PageRows>
      </PageSection>
      <PageSection>
        <PageRows>
          <SettingsLinkRow
            icon={IconAnalytics}
            link={{ to: "/settings/usage" }}
            title="Your usage"
          />
          <Separator />
          {price ? (
            <SettingsLinkRow
              icon={IconCoins}
              link={{ to: "/settings/billing/estimate" }}
              title={estimateTitle(plan)}
            />
          ) : (
            /*
             * Where the server sends no price, the pricing page, as an admin's "See pricing" is and as
             * everyone's Pricing row on the Organization page was.
             */
            <Item
              data-row="pricing"
              render={
                <a
                  href={PRICING_URL}
                  rel="noopener noreferrer"
                  target="_blank"
                />
              }
              size="sm"
            >
              <ItemMedia variant="icon">
                <IconCoins />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Pricing</ItemTitle>
                <ItemDescription>{pricingRow(plan)}</ItemDescription>
              </ItemContent>
              <IconExternalLink className="icon-chevron-right" />
            </Item>
          )}
        </PageRows>
      </PageSection>
    </>
  );
}
