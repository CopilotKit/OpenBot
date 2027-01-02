import { useState } from "react";
import { TopBanner } from "@/components/layout/top-banner";
import { WithContactLink } from "@/components/licence/when-ended";
import { buttonVariants } from "@/components/ui/button";
import { usePaymentStanding } from "@/lib/licence/read-only";
import { personName } from "@/lib/organizations/words";
import { adminsToAsk, askHref, heldBack } from "@/lib/plan/people";
import {
  needsCard,
  type PlanStatus,
  paysByCard,
  usePlan,
} from "@/lib/plan/queries";
import {
  askNamedNotice,
  blockedNotice,
  CONTACT_SALES,
  cardAction,
  heldBackNotice,
  namesAndMore,
  noPaymentPage,
} from "@/lib/plan/words";
import { cn } from "@/lib/utils";

/** How many names the bar shows before it counts the rest. */
const NAMES_SHOWN = 3;

/** How many admins a member's bar names, each with their address. */
const ADMINS_SHOWN = 2;

/** Foreground, not the link variant's primary, which is a mid grey on the dark bar. */
const BAR_LINK = cn(
  buttonVariants({ size: "sm", variant: "link" }),
  "px-0 text-foreground underline",
);

/**
 * A slim bar over every page while Bots can't run until a card is added: the free trial is used up.
 * Nothing while runs are left on the free trial, whose bar lives in Settings, and nothing for a failed
 * payment, which has a bar of its own (`BillingBanner`), so nobody reads that Bots are stopped beside a
 * warning that they still run. An older server says nothing of that payment's state, and there this bar
 * says it, as before (`needsCard`).
 *
 * Only where this OpenBot needs a plan (`required`); a self-hosted OpenBot and OpenBot Desktop draw
 * nothing. An owner or an admin is given the way to add the card (`addCardUrl`, the server's verdict
 * on who may), a member is told who to ask. Nothing while the plan is read, or when it couldn't be.
 *
 * Who, by name, where the server sends them: a member whose runs are held reads the owners and
 * admins (`admins`), each a link to write to them, with their address; an owner or an admin reads
 * how many members wait on the card and the first of their names (`heldBack`), with Add a card, even
 * while their own runs go on. Their addresses are on the Organization page.
 *
 * The same bar as the update and self-host ones, so it reads as OpenBot's own, packed from the left.
 * The card is added on another page, so the button is a link that leaves the app: the person comes
 * back signed in, and Bots run again. One who comes back because no payment page opened reads why
 * instead, with the way to write to sales where their organization is too big to add a card, and
 * without the button where pressing it again can't help.
 */
export function PlanBanner() {
  const plan = usePlan();
  const payment = usePaymentStanding();
  const [cameBack] = useState(() => noPaymentPage(window.location.search));
  if (!plan) return null;
  const noPage = plan.addCardUrl && paysByCard(plan) ? cameBack : null;
  const waiting = heldBack(plan, payment);
  const blocked = needsCard(plan, payment);
  if (!blocked && !waiting && !noPage) return null;
  return (
    <TopBanner
      aria-label="Plan"
      className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-border bg-muted/60 px-4 py-1.5 text-sm"
    >
      {noPage ? (
        <p className="text-foreground" role="status">
          <WithContactLink>{noPage.said}</WithContactLink>
        </p>
      ) : waiting ? (
        <HeldBack blocked={blocked} plan={plan} waiting={waiting} />
      ) : (
        <Blocked plan={plan} />
      )}
      {noPage?.contactSales ? (
        <a className={BAR_LINK} href={CONTACT_SALES.href}>
          {CONTACT_SALES.label}
        </a>
      ) : plan.addCardUrl && noPage?.tryAgain !== false ? (
        <a className={BAR_LINK} href={plan.addCardUrl}>
          {cardAction(plan)}
        </a>
      ) : null}
    </TopBanner>
  );
}

/** The reader's own runs wait: what happened, and for a member, the admins to ask by name. */
function Blocked({ plan }: { plan: PlanStatus }) {
  const admins = plan.addCardUrl ? [] : adminsToAsk(plan);
  if (admins.length === 0)
    return (
      <p className="text-foreground" role="status">
        {blockedNotice(plan)}
      </p>
    );
  const shown = admins.slice(0, ADMINS_SHOWN);
  const more = admins.length - shown.length;
  return (
    <>
      <p className="text-foreground" role="status">
        {askNamedNotice(plan)}
      </p>
      {/* A list of its own, not `contents`: Safari drops a list's role with its box. */}
      <ul
        aria-label="Admins to ask"
        className="flex min-w-0 flex-wrap items-baseline gap-x-4"
      >
        {/* Apart by space alone: a dot between them starts the line when the second one wraps. */}
        {shown.map((admin) => (
          <li className="flex min-w-0 items-baseline gap-x-1.5" key={admin.id}>
            <a className={BAR_LINK} href={askHref(admin, plan)}>
              {personName(admin)}
            </a>
            {admin.name?.trim() ? (
              <span className="text-muted-foreground [overflow-wrap:anywhere]">
                {admin.email}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <span className="text-muted-foreground">and {more} more</span>
      ) : null}
    </>
  );
}

/** For an owner or an admin: how many members wait on the card, and the first of their names. */
function HeldBack({
  blocked,
  plan,
  waiting,
}: {
  blocked: boolean;
  plan: PlanStatus;
  waiting: NonNullable<ReturnType<typeof heldBack>>;
}) {
  const names = waiting.people.slice(0, NAMES_SHOWN).map(personName);
  return (
    <>
      <p className="text-foreground" role="status">
        {heldBackNotice(plan, waiting.count, blocked)}
      </p>
      {names.length > 0 ? (
        <p className="text-muted-foreground" data-slot="held-back-names">
          {namesAndMore(names, waiting.count)}
        </p>
      ) : null}
    </>
  );
}
