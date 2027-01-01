import {
  useInfiniteQuery,
  useMutation,
  useMutationState,
  useQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Fragment, useEffect, useId, useState } from "react";
import {
  IconChevronDown,
  IconChevronRight,
  IconExternalLink,
  IconMail,
  IconOrganization,
  IconSearch,
  IconShield,
  IconUserPlus,
  IconUsersGroup,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { BillingRows } from "@/components/plan/billing-rows";
import { KeepPlanButton } from "@/components/plan/keep-plan-button";
import { PlanPeopleSection } from "@/components/plan/plan-people-section";
import { SettingsLinkRow } from "@/components/settings/settings-link-row";
import { InvitationCount } from "@/components/settings-frame/invitation-count";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Progress,
  ProgressLabel,
  ProgressValue,
} from "@/components/ui/progress";
import { SearchInput } from "@/components/ui/search-input";
import { Separator } from "@/components/ui/separator";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin, type KnownRole } from "@/lib/auth/roles";
import { failureSaid } from "@/lib/load-failure";
import {
  chosenName,
  nameToStore,
  organizationLabel,
} from "@/lib/organizations/label";
import {
  changeMemberRoleMutationKey,
  changeMemberRoleMutationOptions,
  deleteOrganizationMutationOptions,
  leaveOrganizationMutationOptions,
  removeOrganizationMemberMutationKey,
  removeOrganizationMemberMutationOptions,
  renameOrganizationMutationOptions,
} from "@/lib/organizations/mutations";
import {
  type OrganizationMemberSummary,
  type OrganizationSummary,
  organizationMemberPagesQueryOptions,
  useOrganizationChoices,
} from "@/lib/organizations/queries";
import {
  keepInviteForSeat,
  takeInviteAfterSeat,
} from "@/lib/organizations/seat";
import {
  DEACTIVATED,
  givableRoles,
  memberControl,
  memberLine,
  personName,
  removeMemberWords,
  roleChangeQuestion,
  roleInSentence,
  roleName,
} from "@/lib/organizations/words";
import { SEARCH_MAX } from "@/lib/people/queries";
import {
  organizationNeedsCard,
  type PlanStatus,
  planEnding,
  trialRunningLow,
  usePlan,
} from "@/lib/plan/queries";
import {
  cardAction,
  PRICING_URL,
  planSummary,
  pricingRow,
  runsUsed,
  trialUsed,
  whenUsedUp,
} from "@/lib/plan/words";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { PersonAvatar } from "./person-avatar";
import { SentInvitationsSection } from "./sent-invitations-section";

/** The API's cap on an organization's name, so the field stops where the server does. */
const MAX_NAME_LENGTH = 100;

/**
 * The organization the person is working in: its name, who is in it, and the invitations it sent.
 *
 * What a row offers follows the person's role in this organization, which is the server's verdict
 * from the list of their organizations: an owner or an admin renames it, invites people and removes
 * members; a member reads the name and the members, and may leave. The server decides each of them
 * again and its refusal is drawn in its own sentence.
 */
export function OrganizationSettingsPage() {
  const choices = useOrganizationChoices();
  const organization = choices?.organizations.find(
    (one) => one.id === choices.currentId,
  );
  const redesign = useRedesignDrawn();
  // Admin settings is for an admin of the organization the person works in, as Settings' list says.
  const adminSettings = isOrganizationAdmin(
    useQuery(currentUserQueryOptions()).data?.role,
  );
  // Nothing until the list has answered. Where OpenBot lists none, the route never opens this page.
  if (!organization) return null;
  const canManage = isOrganizationAdmin(organization.role);

  if (redesign)
    return (
      <PageShell phoneTitle="Organization" title="Organization">
        <PageSection>
          <PageRows>
            <OrganizationRow
              canManage={canManage}
              organization={organization}
            />
            <Separator />
            <SettingsLinkRow
              icon={IconMail}
              link={{ to: "/invitations" }}
              title="Your invitations"
              value={<InvitationCount />}
            />
          </PageRows>
        </PageSection>
        <PlanPeopleSection />
        <MembersSection organization={organization} />
        {canManage ? (
          <SentInvitationsSection
            offersInvite={false}
            organization={organization}
          />
        ) : null}
        <PageSection>
          <PageRows>
            {canManage ? (
              <>
                <NameRow canManage organization={organization} />
                <Separator />
              </>
            ) : null}
            <SettingsLinkRow
              icon={IconUsersGroup}
              link={{ to: "/settings/teams" }}
              title="Teams"
            />
            {adminSettings ? (
              <>
                <Separator />
                <SettingsLinkRow
                  icon={IconShield}
                  link={{ to: "/admin" }}
                  title="Admin settings"
                />
              </>
            ) : null}
          </PageRows>
        </PageSection>
        {organization.role === "owner" ? (
          <DeleteOrganizationSection organization={organization} />
        ) : null}
      </PageShell>
    );

  return (
    <PageShell
      description={
        canManage
          ? "Rename this organization, invite people to it, and remove members."
          : "See who is in this organization. Its owner and admins manage it."
      }
      title="Organization"
    >
      <PageSection title="Profile">
        <PageRows>
          <NameRow canManage={canManage} organization={organization} />
          <PlanRow />
        </PageRows>
      </PageSection>
      <PlanPeopleSection />
      <MembersSection organization={organization} />
      {canManage ? (
        <SentInvitationsSection organization={organization} />
      ) : null}
      {organization.role === "owner" ? (
        <DeleteOrganizationSection organization={organization} />
      ) : null}
    </PageShell>
  );
}

/**
 * THE ORGANIZATION'S OWN ROW, in the new design: its mark, its name and how many people are in it,
 * and for an owner or an admin Invite, which opens Invite a member as a page of its own.
 *
 * How many is said only once the server has sent the whole list (no next page): the first page
 * alone would undercount a large organization, so a large one says nothing rather than a wrong
 * number. An invitation kept while a seat was added comes back here, where adding the seat returns
 * to (`lib/organizations/seat.ts`), and goes on to the Invite page, which sends it.
 */
function OrganizationRow({
  canManage,
  organization,
}: {
  canManage: boolean;
  organization: OrganizationSummary;
}) {
  const navigate = useNavigate();
  const members = useInfiniteQuery(
    organizationMemberPagesQueryOptions(organization.id, ""),
  );
  const count =
    members.data && !members.hasNextPage
      ? members.data.pages.reduce((all, page) => all + page.members.length, 0)
      : undefined;
  useEffect(() => {
    if (!canManage) return;
    const kept = takeInviteAfterSeat(organization.id);
    if (!kept) return;
    keepInviteForSeat(kept);
    void navigate({ to: "/settings/organization/invite", replace: true });
  }, [canManage, organization.id, navigate]);
  return (
    <Item data-row="organization" size="sm">
      <ItemMedia variant="icon">
        <IconOrganization />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="[overflow-wrap:anywhere]">
          {organizationLabel(organization)}
        </ItemTitle>
        {count === undefined ? null : (
          <ItemDescription>
            {count === 1 ? "1 member" : `${count} members`}
          </ItemDescription>
        )}
      </ItemContent>
      {canManage ? (
        <ItemActions>
          <Button
            render={(props) => (
              <Link {...props} to="/settings/organization/invite" />
            )}
            variant="outline"
          >
            <IconUserPlus />
            Invite
          </Button>
        </ItemActions>
      ) : null}
    </Item>
  );
}

/**
 * The organization's name. A summary that opens a dialog for somebody who may rename it, and the
 * name with nothing to click for a member.
 */
function NameRow({
  canManage,
  organization,
}: {
  canManage: boolean;
  organization: OrganizationSummary;
}) {
  const [open, setOpen] = useState(false);
  if (!canManage) {
    return (
      <Item size="sm">
        <ItemContent>
          <ItemTitle>Name</ItemTitle>
        </ItemContent>
        <ItemActions className="min-w-0 max-w-[60%]">
          <span className="text-end text-muted-foreground text-sm [overflow-wrap:anywhere]">
            {organizationLabel(organization)}
          </span>
        </ItemActions>
      </Item>
    );
  }
  return (
    <>
      <Item
        render={<button onClick={() => setOpen(true)} type="button" />}
        size="sm"
      >
        <ItemContent>
          <ItemTitle>Name</ItemTitle>
          <ItemDescription>{organizationLabel(organization)}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <IconChevronRight className="size-4 text-muted-foreground" />
        </ItemActions>
      </Item>
      <RenameOrganizationDialog
        onOpenChange={setOpen}
        open={open}
        organization={organization}
      />
    </>
  );
}

/**
 * Where the organization stands on its plan, where this OpenBot needs one: on its free trial, on the
 * plan, a failed payment, or none yet. Read-only, with the way to add or update the card for an
 * owner or an admin while Bots can't run (`addCardUrl`, the server's verdict). Nothing, and no
 * divider, where no plan is needed or while it is read.
 *
 * On the free trial it shows how much of it is used, as a bar and the person's own count of Bot
 * runs: "212 of 500 Bot runs used" (`freeRunsUsed` of `freeRunsLimit`, the very count the server
 * bills by), or a percentage from a server that sends no count. Then a line on what happens at the
 * end. From 80% used it offers the card under the bar, where the server sent the way to add one
 * (`addCardUrl`). An owner or an admin then sees the card, and the billing address while
 * it is missing (`BillingRows`). A Pricing row follows, opening the pricing page in a new tab.
 */
function PlanRow() {
  const plan = usePlan();
  if (!plan?.required) return null;
  return (
    <>
      <PlanStanding plan={plan} />
      <BillingRows plan={plan} />
      <Separator />
      <Item
        render={
          <a href={PRICING_URL} rel="noopener noreferrer" target="_blank" />
        }
        size="sm"
      >
        <ItemContent>
          <ItemTitle>Pricing</ItemTitle>
          <ItemDescription>{pricingRow(plan)}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <IconExternalLink className="size-4 shrink-0 text-muted-foreground" />
        </ItemActions>
      </Item>
    </>
  );
}

function PlanStanding({ plan }: { plan: PlanStatus }) {
  const used =
    plan.status === "free" && typeof plan.freeRunsUsedPercent === "number"
      ? plan.freeRunsUsedPercent
      : null;
  if (used !== null)
    return (
      <>
        <Separator />
        <Item size="sm">
          {/* Level with the title, as beside a row's description. */}
          <ItemContent className="min-w-0">
            <ItemTitle>Plan</ItemTitle>
            {/* The primitive's own bar, with the row's own text size. */}
            <Progress className="mt-1 gap-x-3 gap-y-2" value={used}>
              <ProgressLabel className="font-normal text-muted-foreground">
                Free trial
              </ProgressLabel>
              <ProgressValue className="text-foreground">
                {() =>
                  typeof plan.freeRunsUsed === "number" &&
                  typeof plan.freeRunsLimit === "number"
                    ? runsUsed(plan.freeRunsUsed, plan.freeRunsLimit)
                    : trialUsed(used)
                }
              </ProgressValue>
            </Progress>
            <ItemDescription className="mt-1.5 line-clamp-none">
              {whenUsedUp(plan)}
            </ItemDescription>
          </ItemContent>
          {/*
           * The way to add a card, where the server sent one, once most of the trial is used. In the
           * row's actions, on the right, on a line of their own under the bar, so the bar keeps its
           * width in a narrow window.
           */}
          {trialRunningLow(plan) && plan.addCardUrl ? (
            <ItemActions className="basis-full justify-end">
              <a
                className={cn(
                  buttonVariants({ size: "sm", variant: "outline" }),
                )}
                href={plan.addCardUrl}
              >
                {cardAction(plan)}
              </a>
            </ItemActions>
          ) : null}
        </Item>
      </>
    );
  return (
    <>
      <Separator />
      <Item size="sm">
        <ItemContent>
          <ItemTitle>Plan</ItemTitle>
          <ItemDescription>{planSummary(plan)}</ItemDescription>
        </ItemContent>
        {organizationNeedsCard(plan) && plan.addCardUrl ? (
          <ItemActions>
            <a
              className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
              href={plan.addCardUrl}
            >
              {cardAction(plan)}
            </a>
          </ItemActions>
        ) : planEnding(plan) === "keep" ? (
          <KeepPlanButton />
        ) : null}
      </Item>
    </>
  );
}

function RenameOrganizationDialog({
  onOpenChange,
  open,
  organization,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
  organization: OrganizationSummary;
}) {
  const formId = useId();
  const rename = useMutation(renameOrganizationMutationOptions(queryClient));
  const { reset } = rename;
  // What the person chose for it: empty for their own one while it has the name it was given, which
  // every screen calls "Personal" (lib/organizations/label.ts `chosenName`).
  const chosen = chosenName(organization);
  const own = organization.personal;
  const [name, setName] = useState(chosen);

  // Each opening starts from the name it has, and a refusal from the last one is not news about this one.
  useEffect(() => {
    if (open) {
      setName(chosen);
      reset();
    }
  }, [open, chosen, reset]);

  // Their own organization may be left unnamed again: "Personal".
  const canSave = own || name.trim() !== "";
  const save = async () => {
    const stored = nameToStore(organization, name);
    if (stored === undefined) {
      onOpenChange(false);
      return;
    }
    try {
      await rename.mutateAsync({
        organizationId: organization.id,
        name: stored,
      });
    } catch {
      // The error is on the mutation and drawn below; staying open says "not done".
      return;
    }
    onOpenChange(false);
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename organization</DialogTitle>
          <DialogDescription>
            Everybody in this organization sees the new name.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              if (!rename.isPending && canSave) void save();
            }}
          >
            <Field>
              <FieldLabel htmlFor={`${formId}-name`}>Name</FieldLabel>
              <Input
                autoComplete="off"
                autoFocus
                disabled={rename.isPending}
                id={`${formId}-name`}
                maxLength={MAX_NAME_LENGTH}
                onChange={(event) => {
                  setName(event.target.value);
                  reset();
                }}
                {...(own ? { placeholder: "Personal" } : {})}
                value={name}
              />
            </Field>
          </form>
          {rename.error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {failureSaid(rename.error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={rename.isPending || !canSave}
            form={formId}
            size="sm"
            type="submit"
          >
            {rename.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A member and the role they are about to be given. */
export type RoleChange = {
  member: OrganizationMemberSummary;
  role: KnownRole;
};

/**
 * Which members have a write out on their row, by id: their role being changed (from the menu or
 * its dialog), or their membership being ended. Each row waits on its own write alone, so changing
 * one member leaves every other row as it was.
 */
function useMemberWrites() {
  const select = (write: { state: { variables: unknown } }) =>
    (write.state.variables as { personId: string } | undefined)?.personId;
  const changing = useMutationState({
    filters: { mutationKey: changeMemberRoleMutationKey, status: "pending" },
    select,
  });
  const removing = useMutationState({
    filters: {
      mutationKey: removeOrganizationMemberMutationKey,
      status: "pending",
    },
    select,
  });
  return (id: string) => changing.includes(id) || removing.includes(id);
}

/**
 * Who is in the organization, with each person's role, and what their row offers: a Role menu
 * listing the roles the server says the person looking may give them (`assignableRoles`), and
 * Remove or Leave where the membership can end (`removable`). A page at a time, with a search above
 * them that asks the server, as Admin's People does: an organization can have any number of people.
 */
function MembersSection({
  organization,
}: {
  organization: OrganizationSummary;
}) {
  const [search, setSearch] = useState("");
  // Debounced, so typing a name is one request rather than one per keystroke.
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const members = useInfiniteQuery(
    organizationMemberPagesQueryOptions(organization.id, query),
  );
  const rows = members.data?.pages.flatMap((page) => page.members) ?? [];
  const me = useQuery(currentUserQueryOptions()).data;
  const changeRole = useMutation(changeMemberRoleMutationOptions(queryClient));
  const writing = useMemberWrites();
  // Kept while its dialog closes, so the question does not lose its name on the way out.
  const [removing, setRemoving] = useState<OrganizationMemberSummary | null>(
    null,
  );
  const [removeOpen, setRemoveOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [changing, setChanging] = useState<RoleChange | null>(null);
  const [changeOpen, setChangeOpen] = useState(false);
  const viewer = { id: me?.id, role: organization.role };
  const redesign = useRedesignDrawn();

  // Making somebody an owner, and stepping down, are asked about first. The rest apply at once.
  const giveRole = (change: RoleChange) => {
    changeRole.reset();
    if (roleChangeQuestion(change.member, change.role, me?.id)) {
      setChanging(change);
      setChangeOpen(true);
      return;
    }
    changeRole.mutate({
      organizationId: organization.id,
      personId: change.member.id,
      role: change.role,
    });
  };

  return (
    <PageSection title={redesign ? "People" : "Members"}>
      {/*
        Server-side search, as on Admin's People: filtering what already arrived would only search
        the first page, which is the opposite of what somebody looking for a colleague needs.
      */}
      <SearchInput
        aria-label="Search members"
        className="mt-4"
        maxLength={SEARCH_MAX}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Search by name or address"
        value={search}
      />
      {members.isPending ? null : members.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(members.error)}
        </p>
      ) : rows.length === 0 ? (
        // A list with nobody in it at all can't be read by anybody, so this is a search's answer.
        <PageEmpty icon={IconSearch} title="No matches">
          {`Nobody matches "${query}". Clear the search to see them all.`}
        </PageEmpty>
      ) : (
        <PageRows>
          {rows.map((member, index) => {
            const control = memberControl(member, viewer);
            const name = personName(member);
            const roles = givableRoles(member);
            // Only this member's own write holds their row.
            const busy = writing(member.id);
            if (redesign)
              return (
                <Fragment key={member.id}>
                  <PersonRow
                    member={member}
                    opens={control !== null || roles.length > 0}
                    you={member.id === me?.id}
                  />
                  {index !== rows.length - 1 && <Separator />}
                </Fragment>
              );
            return (
              <Fragment key={member.id}>
                <Item size="sm">
                  <ItemMedia>
                    <PersonAvatar person={member} />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle>
                      <span className="truncate">{name}</span>
                      {member.id === me?.id ? (
                        <span className="shrink-0 font-normal text-muted-foreground">
                          You
                        </span>
                      ) : null}
                      {/* Their account is to be deleted: still listed, using nothing, until it goes. */}
                      {member.deactivated ? (
                        <span className="shrink-0 font-normal text-muted-foreground">
                          {DEACTIVATED}
                        </span>
                      ) : null}
                    </ItemTitle>
                    {/* Not opened yet wraps whole words onto a second line, never cut off. */}
                    <ItemDescription
                      className={
                        member.notOpenedYet
                          ? "line-clamp-2 break-words"
                          : "line-clamp-1 break-all"
                      }
                    >
                      {memberLine(member)}
                    </ItemDescription>
                  </ItemContent>
                  {/*
                   * A Role menu and a button are too much beside a name on a phone, so there they
                   * take a line of their own under it, as on a team's people and Admin's People.
                   */}
                  {control || roles.length > 0 ? (
                    <ItemActions className="max-sm:basis-full">
                      {roles.length > 0 ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                aria-label={`Change role for ${name}`}
                                disabled={busy}
                                size="sm"
                                variant="outline"
                              />
                            }
                          >
                            Role
                            <IconChevronDown className="text-muted-foreground" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent
                            align="end"
                            className="w-auto min-w-32"
                          >
                            {roles.map((role) => (
                              <DropdownMenuItem
                                key={role}
                                onClick={() => giveRole({ member, role })}
                              >
                                {roleName(role)}
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                      {!control ? null : control === "leave" ? (
                        <Button
                          onClick={() => setLeaveOpen(true)}
                          size="sm"
                          variant="outline"
                        >
                          Leave organization
                        </Button>
                      ) : (
                        <Button
                          aria-label={`Remove ${name}`}
                          disabled={busy}
                          onClick={() => {
                            setRemoving(member);
                            setRemoveOpen(true);
                          }}
                          size="sm"
                          variant="outline"
                        >
                          Remove
                        </Button>
                      )}
                    </ItemActions>
                  ) : null}
                </Item>
                {index !== rows.length - 1 && <Separator />}
              </Fragment>
            );
          })}
        </PageRows>
      )}
      {/* Only when the server says there is another page, as on Admin's People. */}
      {members.hasNextPage ? (
        <Button
          className="mt-4"
          disabled={members.isFetchingNextPage}
          onClick={() => members.fetchNextPage()}
          size="sm"
          variant="outline"
        >
          {members.isFetchingNextPage ? "Loading…" : "Show more"}
        </Button>
      ) : null}
      {changeRole.error ? (
        <p className="mt-3 text-destructive text-sm" role="alert">
          {failureSaid(changeRole.error)}
        </p>
      ) : null}
      {changing ? (
        <ChangeRoleDialog
          change={changing}
          onOpenChange={setChangeOpen}
          open={changeOpen}
          organization={organization}
          viewerId={me?.id}
        />
      ) : null}
      {removing ? (
        <RemoveMemberDialog
          member={removing}
          onOpenChange={setRemoveOpen}
          open={removeOpen}
          organization={organization}
        />
      ) : null}
      <LeaveOrganizationDialog
        onOpenChange={setLeaveOpen}
        open={leaveOpen}
        organization={organization}
      />
    </PageSection>
  );
}

/**
 * ONE PERSON, in the new design's People list: their picture or initials, their name ("(you)" for
 * the person looking), their address, and their role in a quiet pill. Where the person looking can
 * change their role or end their membership (`opens`), the row is a link to the member's own page,
 * which does both; otherwise it only reads.
 */
function PersonRow({
  member,
  opens,
  you,
}: {
  member: OrganizationMemberSummary;
  opens: boolean;
  you: boolean;
}) {
  const name = personName(member);
  const content = (
    <>
      <ItemMedia>
        <PersonAvatar className="org-initials" person={member} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle>
          <span className="truncate">{you ? `${name} (you)` : name}</span>
        </ItemTitle>
        <ItemDescription
          className={
            member.notOpenedYet
              ? "line-clamp-2 break-words"
              : "line-clamp-1 break-all"
          }
        >
          {member.email || memberLine(member)}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <span className="org-pill" data-role={member.role}>
          {member.deactivated ? DEACTIVATED : roleName(member.role)}
        </span>
        {opens ? (
          <IconChevronRight className="icon-chevron-right size-4 shrink-0 text-muted-foreground" />
        ) : null}
      </ItemActions>
    </>
  );
  if (!opens)
    return (
      <Item data-row="person" size="sm">
        {content}
      </Item>
    );
  return (
    <Item
      data-row="person"
      render={(props) => (
        <Link
          {...props}
          params={{ personId: member.id }}
          to="/settings/organization/members/$personId"
        />
      )}
      size="sm"
    >
      {content}
    </Item>
  );
}

/**
 * Asks before making somebody an owner, or before the person steps down from owner, saying what
 * it means, and then changes the role. A refusal stays in the dialog.
 */
export function ChangeRoleDialog({
  change,
  onOpenChange,
  open,
  organization,
  viewerId,
}: {
  change: RoleChange;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  organization: OrganizationSummary;
  viewerId: string | undefined;
}) {
  const changeRole = useMutation(changeMemberRoleMutationOptions(queryClient));
  const { reset } = changeRole;
  // A refusal from a previous attempt is not news about this one.
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);
  const steppingDown =
    roleChangeQuestion(change.member, change.role, viewerId) === "step-down";

  const confirm = async () => {
    try {
      await changeRole.mutateAsync({
        organizationId: organization.id,
        personId: change.member.id,
        role: change.role,
      });
    } catch {
      // The error is on the mutation and drawn below; staying open says "not done".
      return;
    }
    onOpenChange(false);
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {steppingDown
              ? `Step down as an owner of ${organization.name}?`
              : `Make ${personName(change.member)} an owner of ${organization.name}?`}
          </DialogTitle>
          <DialogDescription>
            {steppingDown
              ? `You become ${roleInSentence(change.role)} and can no longer change who owns this organization. To be an owner again, another owner has to make you one.`
              : "An owner can rename the organization, invite and remove people, and change who owns it. You stay an owner too."}
          </DialogDescription>
        </DialogHeader>
        {changeRole.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(changeRole.error)}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={changeRole.isPending}
            onClick={() => {
              void confirm();
            }}
            size="sm"
            variant={steppingDown ? "destructive" : "default"}
          >
            {changeRole.isPending
              ? "Saving…"
              : steppingDown
                ? "Step down"
                : "Make owner"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Asks before removing somebody, naming them, and removes them. A refusal stays in the dialog. */
export function RemoveMemberDialog({
  member,
  onOpenChange,
  onRemoved,
  open,
  organization,
}: {
  member: OrganizationMemberSummary;
  onOpenChange: (open: boolean) => void;
  /** Told once the server has ended the membership, for a page about that member alone. */
  onRemoved?: () => void;
  open: boolean;
  organization: OrganizationSummary;
}) {
  const remove = useMutation(
    removeOrganizationMemberMutationOptions(queryClient),
  );
  const { reset } = remove;
  // A refusal from a previous attempt is not news about this one.
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  const confirm = async () => {
    try {
      await remove.mutateAsync({
        organizationId: organization.id,
        personId: member.id,
      });
    } catch {
      // The error is on the mutation and drawn below; staying open says "not done".
      return;
    }
    onOpenChange(false);
    onRemoved?.();
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Remove {personName(member)} from {organization.name}?
          </DialogTitle>
          <DialogDescription>
            {removeMemberWords(member, organization.name)}
          </DialogDescription>
        </DialogHeader>
        {remove.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(remove.error)}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={remove.isPending}
            onClick={() => {
              void confirm();
            }}
            size="sm"
            variant="destructive"
          >
            {remove.isPending ? "Removing…" : "Remove"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Asks before the person leaves, and leaves. Leaving the one they work in, they are then working in
 * another of their organizations, at `returnTo` (home unless said), as after a switch. `onLeft`
 * hears it done, for a screen that lists what leaving changes (deleting an account).
 */
export function LeaveOrganizationDialog({
  onLeft,
  onOpenChange,
  open,
  organization,
  returnTo = "/",
}: {
  onLeft?: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  organization: Pick<OrganizationSummary, "id" | "name">;
  returnTo?: string;
}) {
  const navigate = useNavigate();
  const leave = useMutation(
    leaveOrganizationMutationOptions(queryClient, async () => {
      await navigate({ to: returnTo });
    }),
  );
  const { reset } = leave;
  // A refusal from a previous attempt is not news about this one.
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Leave {organization.name}?</DialogTitle>
          <DialogDescription>
            You lose access to its Bots and conversations. What you made here
            stays here. To come back, somebody has to invite you again.
          </DialogDescription>
        </DialogHeader>
        {leave.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(leave.error)}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={leave.isPending}
            onClick={() =>
              leave.mutate(organization.id, {
                onSuccess: () => {
                  onOpenChange(false);
                  onLeft?.();
                },
              })
            }
            size="sm"
            variant="destructive"
          >
            {leave.isPending ? "Leaving…" : "Leave"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Delete the organization, for its owner. Asked in a dialog that wants the organization's name typed,
 * because everything in it goes for everybody and can't come back. The server decides whether it can
 * go: a person's own organization and the one that comes with OpenBot stay, and its refusal is said
 * in its own words in the dialog.
 */
function DeleteOrganizationSection({
  organization,
}: {
  organization: OrganizationSummary;
}) {
  const [open, setOpen] = useState(false);
  return (
    <PageSection
      description="Its Bots, conversations and computers are deleted for everyone. Members keep their accounts and their other organizations."
      title="Delete"
    >
      <Button
        className="mt-4"
        onClick={() => setOpen(true)}
        variant="destructive"
      >
        Delete organization
      </Button>
      <DeleteOrganizationDialog
        onOpenChange={setOpen}
        open={open}
        organization={organization}
      />
    </PageSection>
  );
}

function DeleteOrganizationDialog({
  onOpenChange,
  open,
  organization,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
  organization: OrganizationSummary;
}) {
  const formId = useId();
  const navigate = useNavigate();
  const remove = useMutation(
    deleteOrganizationMutationOptions(queryClient, async () => {
      await navigate({ to: "/" });
    }),
  );
  const { reset } = remove;
  const [typed, setTyped] = useState("");
  const confirmed = typed.trim() === organization.name.trim();

  // Each opening starts empty, and a refusal from the last one is not news about this one.
  useEffect(() => {
    if (open) {
      setTyped("");
      reset();
    }
  }, [open, reset]);

  const confirm = () => {
    if (!confirmed || remove.isPending) return;
    remove.mutate(organization.id, { onSuccess: () => onOpenChange(false) });
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {organization.name}?</DialogTitle>
          <DialogDescription>
            Its Bots stop, and its conversations and computers are deleted for
            everyone in it. You can't undo this.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              confirm();
            }}
          >
            <Field>
              <FieldLabel htmlFor={`${formId}-name`}>
                Type {organization.name} to confirm
              </FieldLabel>
              <Input
                autoComplete="off"
                autoFocus
                disabled={remove.isPending}
                id={`${formId}-name`}
                onChange={(event) => {
                  setTyped(event.target.value);
                  reset();
                }}
                value={typed}
              />
            </Field>
          </form>
          {remove.error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {failureSaid(remove.error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={!confirmed || remove.isPending}
            form={formId}
            size="sm"
            type="submit"
            variant="destructive"
          >
            {remove.isPending ? "Deleting…" : "Delete organization"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
