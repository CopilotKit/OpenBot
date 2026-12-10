import { buttonVariants } from "@/components/ui/button";
import { needsCard, usePlan } from "@/lib/plan/queries";
import { blockedNotice, cardAction } from "@/lib/plan/words";
import { cn } from "@/lib/utils";
import {
  bannerClassName,
  bannerLinkClassName,
} from "@/components/layout/banner";

/**
 * A slim bar over every page while Bots can't run until a card is added or updated: the free trial
 * is used up, or the last payment failed. Nothing while runs are left on the free trial, whose bar
 * lives in Settings.
 *
 * Only where this OpenBot needs a plan (`required`); a self-hosted OpenBot and OpenBot Desktop draw
 * nothing. An owner or an admin is given the way to add the card (`addCardUrl`, the server's verdict
 * on who may), a member is told who to ask. Nothing while the plan is read, or when it couldn't be.
 *
 * The same bar as the update and self-host ones, so it reads as OpenBot's own, packed from the left.
 * The card is added on another page, so the button is a link that leaves the app: the person comes
 * back signed in, and Bots run again.
 */
export function PlanBanner() {
  const plan = usePlan();
  if (!plan || !needsCard(plan)) return null;
  const said = blockedNotice(plan);
  return (
    <aside
      aria-label="Plan"
      className={cn("flex flex-wrap items-center gap-x-2", bannerClassName)}
    >
      <p className="text-foreground" role="status">
        {said}
      </p>
      {plan.addCardUrl ? (
        <a
          className={cn(
            buttonVariants({ size: "sm", variant: "link" }),
            bannerLinkClassName,
          )}
          href={plan.addCardUrl}
        >
          {cardAction(plan)}
        </a>
      ) : null}
    </aside>
  );
}
