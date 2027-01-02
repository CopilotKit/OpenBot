import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, Navigate, useNavigate } from "@tanstack/react-router";
import { IconCreditCard } from "@/components/icons";
import { PageCard, PageEmpty, PageShell } from "@/components/layout/page-shell";
import { Button, buttonVariants } from "@/components/ui/button";
import { useRedesignAnswer } from "@/lib/deployment/queries";
import { billingDay } from "@/lib/licence/billing-words";
import { useBilling } from "@/lib/licence/use-billing";
import { failureSaid } from "@/lib/load-failure";
import { cancelPlanMutationOptions } from "@/lib/plan/mutations";
import { paysByCard, planEnding, planQueryOptions } from "@/lib/plan/queries";
import { cancelWords, onDate } from "@/lib/plan/words";
import { queryClient } from "@/query-client";
import { leavesWithNoCard, planHome } from "./to-organization";

/**
 * Canceling the organization's plan, on a screen of its own that says what it does before it is
 * done: the day it ends, that nothing is deleted, and that the month isn't refunded. Done, the
 * person is back where the plan's screens sit (`planHome`: Billing in the new design, the
 * Organization page in today's), whose Plan row says when it ends and offers to keep it. Where no
 * saved card pays for the plan, today's design has no such screen and its address leads to the
 * Organization page; the new design keeps it under Billing, saying there is nothing to cancel.
 */
export function CancelPlanPage() {
  const redesign = useRedesignAnswer();
  const plan = useQuery(planQueryOptions());
  const { billing } = useBilling();
  const navigate = useNavigate();
  const cancel = useMutation(cancelPlanMutationOptions(queryClient));
  // Canceled here, the plan is one to keep until the screen has changed: it goes on as it was.
  const cancelable = planEnding(plan.data) === "cancel" || cancel.isSuccess;
  // Decided on the server's answer, never before it is in (`useRedesignAnswer`).
  if (plan.isPending || redesign === undefined) return null;
  const home = planHome(redesign);
  if (leavesWithNoCard(plan.data, redesign))
    return <Navigate replace {...home.linkProps} />;
  return (
    <PageShell backButton={home} title="Cancel plan">
      {plan.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(plan.error)}
        </p>
      ) : !paysByCard(plan.data) ? (
        <PageEmpty icon={IconCreditCard} title="There's no plan to cancel here">
          No saved card pays for this organization's plan.
        </PageEmpty>
      ) : !cancelable ? (
        <PageEmpty icon={IconCreditCard} title="There's no plan to cancel here">
          {plan.data.endsAt
            ? `This organization's plan is already canceled. It ends on ${onDate(plan.data.endsAt)}.`
            : "An owner or an admin can cancel a plan that's running."}
        </PageEmpty>
      ) : (
        <PageCard
          footer={
            <>
              <Link
                className={buttonVariants({ variant: "outline" })}
                {...home.linkProps}
              >
                Keep plan
              </Link>
              <Button
                disabled={cancel.isPending || cancel.isSuccess}
                onClick={() =>
                  cancel.mutate(undefined, {
                    onSuccess: () => navigate(home.linkProps),
                  })
                }
                variant="destructive"
              >
                {cancel.isPending ? "Canceling…" : "Cancel plan"}
              </Button>
            </>
          }
        >
          <ul className="flex list-disc flex-col gap-2 ps-5 text-sm">
            {cancelWords(plan.data, billingDay(billing?.locksAt ?? null)).map(
              (said) => (
                <li key={said}>{said}</li>
              ),
            )}
          </ul>
          {cancel.error ? (
            <p className="mt-5 text-destructive text-sm" role="alert">
              {failureSaid(cancel.error)}
            </p>
          ) : null}
        </PageCard>
      )}
    </PageShell>
  );
}
