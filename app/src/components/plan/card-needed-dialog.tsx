import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useSyncExternalStore } from "react";
import sentry from "@/assets/sentry.webp";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { IconCheck, IconPlayerPause } from "@/components/icons";
import { PersonAvatar } from "@/components/organizations/person-avatar";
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
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import {
  type OrganizationMemberSummary,
  organizationMembersQueryOptions,
  useCurrentOrganizationName,
  useOrganizationAdmins,
} from "@/lib/organizations/queries";
import { roleName } from "@/lib/organizations/words";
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
  coversEveryone,
  employeeStoppedWords,
  monthlyTotal,
  PLAN_CARD,
  PRICE_AMOUNT,
  PRICE_PER,
  SENTRY_ALT,
  SENTRY_LINE,
  type StoppedWords,
  stoppedWords,
  trialUsed,
} from "@/lib/plan/words";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Bots can't run until a card is added: the free trial is used up, or the last payment failed.
 * Top to bottom: the person's Bots, faded, marked Paused; the title, and a line with the size of
 * the trial the server sent, how many Bots that paused and that nothing is lost; the trial's bar,
 * full. An admin then gets a plan card (the price, what adding the card does, and what this
 * organization would pay a month) and the one way on (`addCardUrl`, the server's verdict on who may
 * add a card) with Not now beside it. A member gets the owners and admins to ask, as rows
 * (`useOrganizationAdmins`), and Got it. A failed payment has no bar and no plan card.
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
  const stopped = open && !employee;
  // The person's Bots, the same list the sidebar reads, to show what the stop paused.
  const bots = useQuery({
    ...agentListQueryOptions(),
    enabled: stopped && known,
  }).data;
  const words = stoppedWords(plan, addCardUrl, bots?.length);
  // A member is told who to ask by name: the organization's owners and admins, read only for them.
  const admins = useOrganizationAdmins(stopped && words.ask !== null);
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
        <DialogContent
          className="max-w-md gap-5 p-6"
          initialFocus={addCardUrl ? pay : undefined}
        >
          {bots && bots.length > 0 ? <PausedBots bots={bots} /> : null}
          <DialogHeader>
            <DialogTitle className="font-semibold text-lg">
              {words.title}
            </DialogTitle>
            <DialogDescription className="mt-0.5">
              {words.said}
            </DialogDescription>
          </DialogHeader>
          {words.meter || words.plan || words.ask ? (
            <DialogBody className="gap-5">
              {words.meter ? (
                // The same bar as the Plan row in Settings, full.
                <Progress
                  className="gap-2 [&_[data-slot=progress-track]]:h-1.5"
                  value={100}
                >
                  <ProgressLabel>Free trial</ProgressLabel>
                  <ProgressValue>{() => trialUsed(100)}</ProgressValue>
                </Progress>
              ) : null}
              {words.plan ? <PlanCard organizationId={organizationId} /> : null}
              {words.ask ? (
                <AdminsToAsk admins={admins} ask={words.ask} />
              ) : null}
            </DialogBody>
          ) : null}
          <DialogFooter>
            {addCardUrl ? (
              <>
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
              </>
            ) : (
              // A member has no step to take here.
              <Button onClick={hideCardNeeded} size="sm" variant="outline">
                Got it
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}

/** How many Bots are drawn before the rest are counted ("+2"). */
const BOTS_SHOWN = 4;

/**
 * The person's Bots, faded and overlapping, with a Paused pill: what the stop means, shown. Up to
 * four, and the rest counted.
 */
function PausedBots({ bots }: { bots: readonly AgentProfile[] }) {
  const shown = bots.slice(0, BOTS_SHOWN);
  const more = bots.length - shown.length;
  return (
    <div className="flex items-center gap-2.5" data-slot="paused-bots">
      <div className="flex">
        {shown.map((bot, index) => (
          <span
            className={cn(
              "inline-flex rounded-full opacity-90 ring-2 ring-popover saturate-50",
              index > 0 && "-ml-2.5",
            )}
            key={bot.id}
          >
            <AbstractAvatar name={bot.name} seed={bot.avatarSeed} size={36} />
          </span>
        ))}
        {more > 0 ? (
          <span className="-ml-2.5 grid size-9 place-items-center rounded-full bg-muted font-semibold text-muted-foreground text-xs tabular-nums ring-2 ring-popover">
            +{more}
          </span>
        ) : null}
      </div>
      <span className="inline-flex items-center gap-1.5 rounded-full bg-muted py-0.5 pr-2.5 pl-2 font-medium text-muted-foreground text-sm">
        <IconPlayerPause aria-hidden="true" className="size-3" />
        Paused
      </span>
    </div>
  );
}

/**
 * For an admin, what adding a card does: the price, two lines that are true today, and what this
 * organization would pay a month, from its members list once it has answered.
 */
function PlanCard({ organizationId }: { organizationId: string | undefined }) {
  const name = useCurrentOrganizationName();
  const members = useQuery({
    ...organizationMembersQueryOptions(organizationId ?? ""),
    enabled: organizationId !== undefined,
  }).data;
  const total = members?.length ? monthlyTotal(members.length) : null;
  return (
    <div
      className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-border ring-inset"
      data-slot="plan-card"
    >
      <div className="flex items-baseline justify-between gap-3">
        <p className="font-semibold text-sm">{PLAN_CARD.title}</p>
        <p className="whitespace-nowrap text-muted-foreground text-sm">
          <span className="font-semibold text-foreground text-lg tabular-nums">
            {PRICE_AMOUNT}
          </span>{" "}
          {PRICE_PER}
        </p>
      </div>
      <ul className="flex flex-col gap-2 text-sm">
        {[PLAN_CARD.runsAgain, coversEveryone(name)].map((line) => (
          <li className="flex items-start gap-2" key={line}>
            <IconCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {line}
          </li>
        ))}
      </ul>
      {total ? (
        <div className="flex justify-between border-border border-t pt-3 text-muted-foreground text-sm tabular-nums">
          <span>{total.who}</span>
          <span className="font-medium text-foreground">{total.cost}</span>
        </div>
      ) : null}
    </div>
  );
}

/** How many admins are listed before the rest are counted. */
const ADMINS_SHOWN = 3;

/**
 * For a member, who to ask: the organization's owners and admins as rows, with their role. With
 * nobody to name (still being read, or couldn't be), the sentence stands on its own.
 */
function AdminsToAsk({
  admins,
  ask,
}: {
  admins: readonly OrganizationMemberSummary[];
  ask: NonNullable<StoppedWords["ask"]>;
}) {
  if (admins.length === 0)
    return <p className="text-foreground text-sm text-pretty">{ask.alone}</p>;
  const shown = admins.slice(0, ADMINS_SHOWN);
  const more = admins.length - shown.length;
  return (
    <div data-slot="admins-to-ask">
      <p className="mb-1 font-medium text-muted-foreground text-sm">
        {ask.label}
      </p>
      <ul className="flex flex-col divide-y divide-border">
        {shown.map((admin) => (
          <li className="flex items-center gap-2.5 py-2" key={admin.id}>
            <PersonAvatar className="size-7" person={admin} />
            <div className="min-w-0">
              <p className="truncate font-medium text-sm">
                {admin.name?.trim() || admin.email}
              </p>
              {admin.name?.trim() ? (
                <p className="truncate text-muted-foreground text-xs">
                  {admin.email}
                </p>
              ) : null}
            </div>
            <span className="ml-auto shrink-0 text-muted-foreground text-xs">
              {roleName(admin.role)}
            </span>
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <p className="text-muted-foreground text-xs">And {more} more</p>
      ) : null}
      {ask.note ? (
        <p className="mt-2 text-muted-foreground text-sm">{ask.note}</p>
      ) : null}
    </div>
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
