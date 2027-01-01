import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";
import { Fragment } from "react";
import { IconExternalLink, IconReceipt } from "@/components/icons";
import { PageEmpty, PageRows, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useRedesignAnswer } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import {
  paysByCard,
  planInvoicePagesQueryOptions,
  planQueryOptions,
} from "@/lib/plan/queries";
import { invoiceStatus, invoiceTotal, onDate } from "@/lib/plan/words";
import { TO_ORGANIZATION } from "./to-organization";

/**
 * What the organization has been billed for its plan, the latest first, a page at a time. Each opens
 * in a new tab on the payment company's own page, where it can be saved; a refunded one on its receipt. Only for an owner or an
 * admin the server sends the payment page (`billingUrl`); anybody else is told who can see them. Where no saved
 * card pays for the plan there is no such screen, and its address leads to the Organization page.
 */
export function PlanInvoicesPage() {
  const redesign = useRedesignAnswer();
  const plan = useQuery(planQueryOptions());
  const byCard = plan.data !== undefined && paysByCard(plan.data);
  const allowed = byCard && Boolean(plan.data?.billingUrl);
  const invoices = useInfiniteQuery({
    ...planInvoicePagesQueryOptions(),
    enabled: allowed,
  });
  const rows = invoices.data?.pages.flatMap((page) => page.invoices) ?? [];
  const error = plan.error ?? invoices.error;
  // Decided on the server's answer, never before it is in (`useRedesignAnswer`).
  if (plan.isPending || redesign === undefined) return null;
  /*
   * No card pays for the plan (no plan yet, or one paid another way): today's design has no such
   * screen and goes to the Organization page. The new design keeps Invoices under Billing, as its
   * design has it, with nothing billed here yet.
   */
  if (plan.data && !byCard && !redesign)
    return <Navigate replace {...TO_ORGANIZATION.linkProps} />;
  return (
    <PageShell
      backButton={TO_ORGANIZATION}
      description="Open an invoice to see it or save a copy."
      title="Invoices"
    >
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : !byCard ? (
        <PageEmpty icon={IconReceipt} title="No invoices yet">
          Your first one shows here when your paid plan starts.
        </PageEmpty>
      ) : !allowed ? (
        <PageEmpty icon={IconReceipt} title="There are no invoices to see here">
          An owner or an admin can see them where OpenBot bills the
          organization.
        </PageEmpty>
      ) : invoices.isPending ? null : rows.length === 0 ? (
        <PageEmpty icon={IconReceipt} title="No invoices yet">
          Your first one shows here when your paid plan starts.
        </PageEmpty>
      ) : (
        <PageRows>
          {rows.map((invoice, index) => (
            <Fragment key={invoice.id}>
              <Item
                render={
                  <a
                    href={invoice.url}
                    rel="noopener noreferrer"
                    target="_blank"
                  />
                }
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>{onDate(invoice.issuedAt)}</ItemTitle>
                  <ItemDescription>
                    {invoiceStatus(
                      invoice.status,
                      invoice.refundedCents === undefined
                        ? undefined
                        : invoiceTotal(invoice.refundedCents),
                    )}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-sm tabular-nums">
                    {invoiceTotal(invoice.totalCents)}
                  </span>
                  <IconExternalLink className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
              {index !== rows.length - 1 && <Separator />}
            </Fragment>
          ))}
        </PageRows>
      )}
      {invoices.hasNextPage ? (
        <Button
          className="mt-4"
          disabled={invoices.isFetchingNextPage}
          onClick={() => invoices.fetchNextPage()}
          size="sm"
          variant="outline"
        >
          {invoices.isFetchingNextPage ? "Loading…" : "Show more"}
        </Button>
      ) : null}
    </PageShell>
  );
}
