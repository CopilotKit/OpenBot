import { Fragment } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { PersonAvatar } from "@/components/organizations/person-avatar";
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
import { usePaymentStanding } from "@/lib/licence/read-only";
import { personName, roleName } from "@/lib/organizations/words";
import {
  adminsToAsk,
  askHref,
  heldBack,
  type PlanPerson,
} from "@/lib/plan/people";
import { needsCard, type PlanStatus, usePlan } from "@/lib/plan/queries";
import { ASK_SECTION, cardAction, HELD_BACK_SECTION } from "@/lib/plan/words";
import { cn } from "@/lib/utils";

/**
 * On the Organization page, under its plan, the people the plan names, where the server sends them:
 *
 * - for an owner or an admin, the members whose Bots can't run until a card is added (`heldBack`),
 *   each with their address, how many in all, and Add a card beside the title;
 * - for a member whose own Bots can't run, the owners and admins who can add the card (`admins`),
 *   each address a link that starts an email asking them to.
 *
 * Nothing otherwise, and nothing on an OpenBot that needs no plan. Rows read, not pressed, so they
 * have no chevron (a read-only row, as the Name row is for a member).
 */
export function PlanPeopleSection() {
  const plan = usePlan();
  const payment = usePaymentStanding();
  if (!plan?.required) return null;
  const waiting = heldBack(plan, payment);
  if (waiting) return <HeldBackSection plan={plan} waiting={waiting} />;
  const admins =
    needsCard(plan, payment) && !plan.addCardUrl ? adminsToAsk(plan) : [];
  if (admins.length === 0) return null;
  return (
    <PageSection
      description={
        plan.status === "past_due"
          ? ASK_SECTION.descriptionPastDue
          : ASK_SECTION.description
      }
      id="plan-admins"
      title={ASK_SECTION.title}
    >
      <PageRows>
        {admins.map((admin, index) => (
          <Fragment key={admin.id}>
            {index > 0 ? <Separator /> : null}
            <PersonRow
              action={
                <span className="text-muted-foreground text-sm">
                  {roleName(admin.role)}
                </span>
              }
              href={askHref(admin, plan)}
              person={admin}
            />
          </Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
}

function HeldBackSection({
  plan,
  waiting,
}: {
  plan: PlanStatus;
  waiting: NonNullable<ReturnType<typeof heldBack>>;
}) {
  const more = waiting.count - waiting.people.length;
  return (
    <PageSection
      action={
        plan.addCardUrl ? (
          <a
            className={cn(buttonVariants({ size: "sm" }))}
            href={plan.addCardUrl}
          >
            {cardAction(plan)}
          </a>
        ) : null
      }
      count={waiting.count}
      description={
        plan.status === "past_due"
          ? HELD_BACK_SECTION.descriptionPastDue
          : HELD_BACK_SECTION.description
      }
      id="plan-held-back"
      title={HELD_BACK_SECTION.title}
    >
      <PageRows>
        {waiting.people.map((person, index) => (
          <Fragment key={person.id}>
            {index > 0 ? <Separator /> : null}
            <PersonRow person={person} />
          </Fragment>
        ))}
        {more > 0 ? (
          <>
            <Separator />
            <Item size="sm">
              <ItemContent>
                <ItemDescription>
                  And {more.toLocaleString()} more
                </ItemDescription>
              </ItemContent>
            </Item>
          </>
        ) : null}
      </PageRows>
    </PageSection>
  );
}

/** One person: their picture, their name, and their address, a link where there is one to follow. */
function PersonRow({
  action,
  href,
  person,
}: {
  action?: React.ReactNode;
  href?: string;
  person: PlanPerson;
}) {
  const named = Boolean(person.name?.trim());
  return (
    <Item size="sm">
      <ItemMedia>
        <PersonAvatar person={person} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="[overflow-wrap:anywhere]">
          {personName(person)}
        </ItemTitle>
        {named || href ? (
          <ItemDescription className="line-clamp-1 break-all">
            {href ? (
              <a
                className="underline underline-offset-2 hover:text-foreground"
                href={href}
              >
                {person.email}
              </a>
            ) : (
              person.email
            )}
          </ItemDescription>
        ) : null}
      </ItemContent>
      {action ? <ItemActions>{action}</ItemActions> : null}
    </Item>
  );
}
