import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useSyncExternalStore } from "react";
import sentry from "@/assets/sentry.webp";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Progress,
  ProgressLabel,
  ProgressValue,
} from "@/components/ui/progress";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { withAdmins } from "@/lib/organizations/admin-names";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { useOrganizationAdmins } from "@/lib/organizations/queries";
import {
  cardNeededShown,
  hideCardNeeded,
  refusalAddCardUrl,
  rememberTrialUsedUpAnnounced,
  showCardNeeded,
  subscribeCardNeeded,
  trialUsedUpAnnounced,
} from "@/lib/plan/card-needed";
import {
  employeeTrialUsedUp,
  needsCard,
  type PlanStatus,
  planKeys,
  planQueryOptions,
  trialUsedUp,
} from "@/lib/plan/queries";
import {
  cardAction,
  employeeStoppedWords,
  PRICE_AMOUNT,
  PRICE_COVERS,
  PRICE_PER,
  SENTRY_ALT,
  SENTRY_LINE,
  stoppedWords,
  trialUsed,
} from "@/lib/plan/words";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Bots can't run until a card is added: the free trial is used up, or the last payment failed.
 * Title, one line with the size of the trial the server sent and that nothing is lost, the price,
 * and the one way on for an admin (`addCardUrl`, the server's verdict on who may add a card), with
 * Not now beside it. A member is told to ask an admin, by name where the members list has them
 * (`useOrganizationAdmins`).
 *
 * One for the whole app, mounted once in the signed-in layout so every skin, and OpenBot Desktop's
 * window, which shows the same app, has it. It opens by itself once for a person in an
 * organization, when the plan read first says the trial is used up, and this browser remembers it
 * did: a reload, a link opened afresh, or coming Back from the payment page don't open it again.
 * After that it opens every time the person tries something that uses the AI (`stopIfNeedsCard`,
 * and any PLAN_REQUIRED refusal from the server). Closing it lasts until the next try.
 *
 * The plan is read again each time it opens, so the words follow what the server says now; and when
 * that read says Bots can run (a card was added on another page), it closes by itself. Opened by a
 * refusal while the plan as last read still says runs are left, who it is talking to comes from the
 * refusal, which carries the payment page only for an owner or an admin: an admin never reads the
 * member's line while the plan is read again.
 *
 * A CopilotKit employee's runs are never refused for want of a plan. Once their trial is used up it
 * opens by itself once with the same words, plus a thank-you in place of the way to pay, and a
 * photo of Sentry, loaded only then. Nothing
 * stops their AI actions (`needsCard` is false for them, whatever the organization's status, a
 * failed payment included), so it never opens on one.
 */
export function CardNeededDialog() {
  const open = useSyncExternalStore(
    subscribeCardNeeded,
    cardNeededShown,
    cardNeededShown,
  );
  const organizationId = useCurrentOrganizationId();
  const known = organizationId !== undefined;
  const read = useQuery({ ...planQueryOptions(), enabled: known });
  const personId = useQuery({ ...currentUserQueryOptions(), enabled: known })
    .data?.id;
  const plan = read.data;
  const usedUp = trialUsedUp(plan);

  // Closed when the layout holding it goes (signing out), so it never reopens by itself later.
  useEffect(() => () => hideCardNeeded(), []);

  useEffect(() => {
    if (!usedUp || !personId || !organizationId) return;
    if (trialUsedUpAnnounced(personId, organizationId)) return;
    rememberTrialUsedUpAnnounced(personId, organizationId);
    showCardNeeded();
  }, [usedUp, personId, organizationId]);

  // When it opened, so only a plan read after that can close it.
  const openedAt = useRef(0);
  useEffect(() => {
    if (!open || !known) return;
    openedAt.current = Date.now();
    void queryClient.invalidateQueries({ queryKey: planKeys.all });
  }, [open, known]);
  useEffect(() => {
    if (!open || !plan || read.dataUpdatedAt < openedAt.current) return;
    const runs =
      !plan.required || plan.status === "active" || plan.status === "trialing";
    if (runs) hideCardNeeded();
  }, [open, plan, read.dataUpdatedAt]);

  // The plan once it says a card is needed; until then, what the refusal that opened it said. A
  // CopilotKit employee never pays, so they get no way to pay, only a way to close.
  const employee = employeeTrialUsedUp(plan);
  const addCardUrl = employee
    ? null
    : plan && needsCard(plan)
      ? plan.addCardUrl
      : refusalAddCardUrl();
  const words = stoppedWords(plan, addCardUrl);
  // A member is told who to ask by name: the organization's owners and admins, read only for them.
  const admins = useOrganizationAdmins(open && !employee && words.ask !== null);
  // Focus starts on the way on, as it did before Not now stood in front of it.
  const pay = useRef<HTMLAnchorElement>(null);
  return (
    <Dialog
      onOpenChange={(next) => (next ? showCardNeeded() : hideCardNeeded())}
      open={open}
    >
      {employee ? (
        <EmployeeContent plan={plan} />
      ) : (
        <DialogContent initialFocus={addCardUrl ? pay : undefined}>
          <DialogHeader>
            <DialogTitle>{words.title}</DialogTitle>
            <DialogDescription>{words.said}</DialogDescription>
          </DialogHeader>
          {words.price || words.ask ? (
            <DialogBody className="mt-1">
              {words.price ? (
                <div className="flex flex-col gap-1">
                  <p className="text-foreground">
                    <span className="font-heading font-semibold text-3xl tabular-nums">
                      {PRICE_AMOUNT}
                    </span>{" "}
                    <span className="text-muted-foreground text-sm">
                      {PRICE_PER}
                    </span>
                  </p>
                  <p className="text-muted-foreground text-sm text-pretty">
                    {PRICE_COVERS}
                  </p>
                </div>
              ) : null}
              {words.ask ? (
                <p className="text-foreground text-sm text-pretty">
                  {withAdmins(words.ask, admins)}
                </p>
              ) : null}
            </DialogBody>
          ) : null}
          {/* A member has no step to take here: the × closes it. */}
          {addCardUrl ? (
            <DialogFooter className="mt-1">
              <Button onClick={hideCardNeeded} size="sm" variant="outline">
                Not now
              </Button>
              <a
                className={cn(buttonVariants({ size: "sm" }))}
                href={addCardUrl}
                ref={pay}
              >
                {plan ? cardAction(plan) : "Add a card"}
              </a>
            </DialogFooter>
          ) : null}
        </DialogContent>
      )}
    </Dialog>
  );
}

/**
 * A CopilotKit employee's dialog once their free trial is used up, as it was asked for: the same
 * news and the full bar, a thank-you in place of the way to pay, and a photo of Sentry, loaded only
 * here. Only a way to close.
 */
function EmployeeContent({ plan }: { plan: PlanStatus | undefined }) {
  const words = employeeStoppedWords(plan);
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{words.title}</DialogTitle>
        <DialogDescription>{words.said}</DialogDescription>
      </DialogHeader>
      <DialogBody className="mt-1">
        {/* The same bar as the Plan row in Settings, full. */}
        <Progress className="gap-2" value={100}>
          <ProgressLabel>Free trial</ProgressLabel>
          <ProgressValue>{() => trialUsed(100)}</ProgressValue>
        </Progress>
        <p className="text-foreground text-sm text-pretty">{words.next}</p>
        {/* Drawn only here, and lazily, so nobody else ever downloads it. */}
        <img
          alt={SENTRY_ALT}
          className="h-auto w-full shrink-0 rounded-lg object-cover"
          decoding="async"
          height={600}
          loading="lazy"
          src={sentry}
          width={800}
        />
        <p className="text-foreground text-sm text-pretty">{SENTRY_LINE}</p>
      </DialogBody>
    </DialogContent>
  );
}
