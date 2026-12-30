import { useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useSyncExternalStore } from "react";
import sentry from "@/assets/sentry.webp";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { IconCheck, IconPlayerPause } from "@/components/icons";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { Badge } from "@/components/ui/badge";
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
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Progress,
  ProgressLabel,
  ProgressValue,
} from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useHeldBilling } from "@/components/licence/billing-context";
import { ReadOnlyDialog } from "@/components/licence/read-only";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { inBackground } from "@/lib/in-background";
import { readBillingAgain } from "@/lib/licence/billing";
import { usePaymentStanding } from "@/lib/licence/read-only";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import {
  type OrganizationMemberSummary,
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
import { adminsToAsk, askHref } from "@/lib/plan/people";
import {
  employeeTrialUsedUp,
  needsCard,
  type PlanStatus,
  planKeys,
  planQueryOptions,
  trialUsedUp,
  useSeatPrice,
} from "@/lib/plan/queries";
import {
  cardAction,
  cardAddsSeats,
  coversEveryone,
  employeeStoppedWords,
  PLAN_CARD,
  planCardPrice,
  SENTRY_ALT,
  SENTRY_LINE,
  type StoppedWords,
  stoppedWords,
  trialUsed,
} from "@/lib/plan/words";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * What somebody tried is stopped for want of a payment. While OpenBot is read-only for one, on either
 * product, the dialog says that (`ReadOnlyDialog`). Otherwise, on OpenBot Cloud, Bots can't run until a
 * card is added: the free trial is used up, or, from an older server, the last payment failed.
 * Top to bottom: the person's Bots, marked Paused; the title, and a line with the size of
 * the trial the server sent, how many Bots that paused and that nothing is lost; the trial's bar,
 * full. An admin then gets a plan card (the price and what adding the card does) and the one way
 * on (`addCardUrl`, the server's verdict on who may add a card) with Not now beside it. A member gets the owners and admins to ask, as rows
 * (the plan's `admins`, or `useOrganizationAdmins` from a server that sends none), each address a
 * link to write to them, and Got it. A failed payment has no bar and no plan card.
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
  const licensed =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.licenceStatus === true;
  const open = useSyncExternalStore(
    subscribeCardNeeded,
    cardNeededShown,
    cardNeededShown,
  );
  const held = useHeldBilling();
  const locked = held?.status === "locked";
  // Whatever is held may be from before somebody paid, or from before it was locked.
  useEffect(() => {
    if (open) inBackground(readBillingAgain(queryClient));
  }, [open]);
  // Closed when the layout holding it goes (signing out), so it never reopens by itself later.
  useEffect(() => () => hideCardNeeded(), []);
  /*
   * Open again by itself: a dialog that said OpenBot is read-only goes the moment it isn't, and never
   * turns into the other one.
   */
  const wasLocked = useRef(false);
  useEffect(() => {
    if (wasLocked.current && !locked) hideCardNeeded();
    wasLocked.current = locked;
  }, [locked]);
  if (held && locked) return <ReadOnlyDialog held={held} open={open} />;
  return licensed ? null : <CloudCardNeededDialog open={open} />;
}

function CloudCardNeededDialog({ open }: { open: boolean }) {
  const payment = usePaymentStanding();
  const organizationId = useCurrentOrganizationId();
  const known = organizationId !== undefined;
  const read = useQuery({ ...planQueryOptions(), enabled: known });
  const personId = useQuery({ ...currentUserQueryOptions(), enabled: known })
    .data?.id;
  const plan = read.data;
  const usedUp = trialUsedUp(plan);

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
    // Behind on a payment, Bots still run until the billing state says it is locked (`needsCard`).
    const runs =
      !plan.required ||
      plan.status === "active" ||
      plan.status === "trialing" ||
      (plan.status === "past_due" && payment === "runs");
    if (runs) hideCardNeeded();
  }, [open, payment, plan, read.dataUpdatedAt]);

  // The plan once it says a card is needed; until then, what the refusal that opened it said. A
  // CopilotKit employee never pays, so they get no way to pay, only a way to close.
  const employee = employeeTrialUsedUp(plan);
  const addCardUrl = employee
    ? null
    : plan && needsCard(plan, payment)
      ? plan.addCardUrl
      : refusalAddCardUrl();
  const stopped = open && !employee;
  // The person's own Bots, from the list the sidebar reads: what the stop paused. Not the Bots
  // shared with them, which aren't theirs to call paused.
  const bots = useQuery({
    ...agentListQueryOptions(),
    enabled: stopped && known,
  }).data?.filter((bot) => bot.mine);
  const words = stoppedWords(plan, addCardUrl, bots?.length);
  // A member is told who to ask by name: the owners and admins the plan names (`admins`), or, from a
  // server that sends none, the organization's members list, read only then.
  const named = adminsToAsk(plan);
  const listed = useOrganizationAdmins(
    stopped && words.ask !== null && named.length === 0,
  );
  const admins: readonly AdminToAsk[] = named.length > 0 ? named : listed;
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
          {bots && bots.length > 0 ? <PausedBots bots={bots} /> : null}
          <DialogHeader>
            <DialogTitle>{words.title}</DialogTitle>
            <DialogDescription>{words.said}</DialogDescription>
          </DialogHeader>
          {words.meter || words.plan || words.ask ? (
            <DialogBody>
              {words.meter ? (
                // The same bar as the Plan row in Settings, full.
                <Progress className="gap-2" value={100}>
                  <ProgressLabel>Free trial</ProgressLabel>
                  <ProgressValue>{() => trialUsed(100)}</ProgressValue>
                </Progress>
              ) : null}
              {words.plan ? <PlanCard plan={plan} /> : null}
              {words.ask ? (
                <AdminsToAsk admins={admins} ask={words.ask} plan={plan} />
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
 * The person's Bots, overlapping, with a Paused badge: what the stop means, shown. Up to four, and
 * the rest counted on a circle the size of an avatar. The badge says they are paused, so the
 * avatars keep their own colors rather than a faded shade of their own.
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
              "inline-flex rounded-full ring-2 ring-popover",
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
      <Badge variant="muted">
        <IconPlayerPause aria-hidden="true" data-icon="inline-start" />
        Paused
      </Badge>
    </div>
  );
}

/**
 * For an admin, what adding a card does: the price and what is true today, with what an invitation
 * does where a saved card adds the seat by itself. The total is the server's, never one worked out
 * here: the members list includes people who may not be billed, so it could disagree with the bill.
 */
function PlanCard({ plan }: { plan: PlanStatus | undefined }) {
  const name = useCurrentOrganizationName();
  const seats = useSeatPrice(plan);
  const price = planCardPrice(plan, seats);
  return (
    <Item data-plan-card="" variant="outline">
      {/* A price that names the tax is too long to sit beside the title on a phone: it goes under it. */}
      <ItemContent
        className={plan?.cardOnFile === undefined ? undefined : "min-w-max"}
      >
        <ItemTitle>{PLAN_CARD.title}</ItemTitle>
      </ItemContent>
      <ItemActions className="whitespace-nowrap text-muted-foreground">
        {price ? (
          <span>
            <span className="font-medium text-foreground text-sm tabular-nums">
              {price.amount}
            </span>{" "}
            {price.per}
          </span>
        ) : null}
      </ItemActions>
      {/* The full width under the title and the price, so each line fits on one. */}
      <ItemFooter>
        <ul className="flex w-full flex-col gap-1.5 text-sm">
          {[
            PLAN_CARD.runsAgain,
            coversEveryone(name, seats),
            cardAddsSeats(plan, seats),
          ]
            .filter((line) => line !== null)
            .map((line) => (
              <li className="flex items-start gap-2" key={line}>
                <IconCheck
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0"
                />
                {line}
              </li>
            ))}
        </ul>
      </ItemFooter>
    </Item>
  );
}

/** How many admins are listed before the rest are counted. */
const ADMINS_SHOWN = 3;

/** An owner or an admin to ask, from the plan or from the members list. */
type AdminToAsk = Pick<
  OrganizationMemberSummary,
  "id" | "name" | "email" | "image" | "role"
>;

/**
 * For a member, who to ask: the organization's owners and admins as rows, with their role and
 * their address, a link to write to them. With nobody to name (still being read, or couldn't be),
 * the sentence stands on its own.
 */
function AdminsToAsk({
  admins,
  ask,
  plan,
}: {
  admins: readonly AdminToAsk[];
  ask: NonNullable<StoppedWords["ask"]>;
  plan: PlanStatus | undefined;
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
      <ItemGroup className="gap-0">
        {shown.map((admin, index) => (
          <Fragment key={admin.id}>
            {index > 0 ? <Separator /> : null}
            {/*
             * Flush with the label above and the dialog's title: every `Item` size pads 10px or more
             * in from the sides, and none has no inset. These rows are read, not pressed, so there is
             * no hover fill for the padding to make room for.
             */}
            <Item className="px-0" role="listitem" size="xs">
              <ItemMedia>
                <PersonAvatar className="size-7" person={admin} />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="line-clamp-none [overflow-wrap:anywhere]">
                  {admin.name?.trim() || <AskLink admin={admin} plan={plan} />}
                </ItemTitle>
                {admin.name?.trim() ? (
                  <ItemDescription className="[overflow-wrap:anywhere]">
                    <AskLink admin={admin} plan={plan} />
                  </ItemDescription>
                ) : null}
              </ItemContent>
              <ItemActions className="text-muted-foreground text-xs">
                {roleName(admin.role)}
              </ItemActions>
            </Item>
          </Fragment>
        ))}
      </ItemGroup>
      {more > 0 ? (
        <p className="text-muted-foreground text-xs">And {more} more</p>
      ) : null}
      {ask.note ? (
        <p className="mt-2 text-muted-foreground text-sm">{ask.note}</p>
      ) : null}
    </div>
  );
}

/** An admin's address, a link that starts an email asking them for the card. */
function AskLink({
  admin,
  plan,
}: {
  admin: AdminToAsk;
  plan: PlanStatus | undefined;
}) {
  if (!plan) return <>{admin.email}</>;
  return (
    <a
      className="underline underline-offset-2 hover:text-foreground"
      href={askHref(admin, plan)}
    >
      {admin.email}
    </a>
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
