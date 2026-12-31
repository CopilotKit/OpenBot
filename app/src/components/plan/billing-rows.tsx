import { Link, type LinkProps } from "@tanstack/react-router";
import { useState } from "react";
import { IconChevronRight } from "@/components/icons";
import { WithContactLink } from "@/components/licence/when-ended";
import { buttonVariants } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { addSeatAddress } from "@/lib/organizations/seat";
import { type PlanStatus, planEnding, useSeatPrice } from "@/lib/plan/queries";
import {
  ADDRESS_NEEDED,
  CANCEL_ROW,
  CONTACT_SALES,
  cardRowWords,
  INVOICES_ROW,
  noPaymentPage,
} from "@/lib/plan/words";
import { cn } from "@/lib/utils";

/**
 * Under the Plan row, for an owner or an admin of an organization that can pay with a saved card
 * (`billingUrl`, the server's verdict): the card, which they can add before anything needs one, and
 * the billing address while it is missing. What saving a card leads to is said here, before they
 * open the page that saves it.
 *
 * While the Plan row offers its own Add a card or Update card (`addCardUrl`), the card row stays
 * away, so there is one button for one thing.
 *
 * Both are links that leave OpenBot and come back to this page. When no payment page opened the
 * person is sent straight back, and told why here, or in the bar over every page while that one has
 * the way to add the card (`addCardUrl`).
 *
 * Then the invoices, and canceling the plan while there is one to cancel, each a screen of its own.
 * A canceled plan is kept from the Plan row, which says when it ends.
 */
export function BillingRows({ plan }: { plan: PlanStatus }) {
  const [noPage] = useState(() => noPaymentPage(window.location.search));
  const price = useSeatPrice(plan);
  if (!plan.billingUrl) return null;
  const card = plan.addCardUrl ? null : cardRowWords(plan, price);
  const href = addSeatAddress(plan.billingUrl);
  return (
    <>
      {card ? (
        <BillingRow action={card.action} href={href} title="Card">
          {card.said}
        </BillingRow>
      ) : null}
      {plan.billingAddressNeeded ? (
        <BillingRow
          action={ADDRESS_NEEDED.action}
          href={href}
          title="Billing address"
        >
          {ADDRESS_NEEDED.said}
        </BillingRow>
      ) : null}
      {noPage && !plan.addCardUrl ? (
        <p
          className={cn(
            "px-4 pb-3 text-sm",
            noPage.contactSales ? "text-foreground" : "text-destructive",
          )}
          role="alert"
        >
          <WithContactLink>{noPage.said}</WithContactLink>
          {noPage.contactSales ? (
            <>
              {" "}
              <a
                className="whitespace-nowrap underline"
                href={CONTACT_SALES.href}
              >
                {CONTACT_SALES.label}
              </a>
            </>
          ) : null}
        </p>
      ) : null}
      <ScreenRow
        said={INVOICES_ROW}
        title="Invoices"
        to="/settings/organization/invoices"
      />
      {planEnding(plan) === "cancel" ? (
        <ScreenRow
          said={CANCEL_ROW}
          title="Cancel plan"
          to="/settings/organization/cancel-plan"
        />
      ) : null}
    </>
  );
}

/** A row that opens a screen of its own. */
function ScreenRow({
  said,
  title,
  to,
}: {
  said: string;
  title: string;
  to: LinkProps["to"];
}) {
  return (
    <>
      <Separator />
      <Item render={<Link to={to} />} size="sm">
        <ItemContent>
          <ItemTitle>{title}</ItemTitle>
          <ItemDescription>{said}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <IconChevronRight className="size-4 text-muted-foreground" />
        </ItemActions>
      </Item>
    </>
  );
}

function BillingRow({
  action,
  children,
  href,
  title,
}: {
  action: string;
  children: string;
  href: string;
  title: string;
}) {
  return (
    <>
      <Separator />
      <Item size="sm">
        <ItemContent className="min-w-0">
          <ItemTitle>{title}</ItemTitle>
          {/* Whole: this is what the person agrees to by saving a card. */}
          <ItemDescription className="line-clamp-none">
            {children}
          </ItemDescription>
        </ItemContent>
        {/* On a phone the button takes a line under the words, as an invitation's buttons do. */}
        <ItemActions className="max-sm:basis-full">
          <a
            className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
            href={href}
          >
            {action}
          </a>
        </ItemActions>
      </Item>
    </>
  );
}
