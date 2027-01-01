import { useMutation, useQuery } from "@tanstack/react-query";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { IconUserMinus } from "@/components/icons";
import {
  PageEmpty,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useRedesignAnswer } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import { changeMemberRoleMutationOptions } from "@/lib/organizations/mutations";
import {
  type OrganizationMemberSummary,
  type OrganizationSummary,
  organizationMembersNamedQueryOptions,
  useOrganizationChoices,
} from "@/lib/organizations/queries";
import {
  givableRoles,
  memberControl,
  personName,
  roleChangeQuestion,
  roleName,
} from "@/lib/organizations/words";
import { queryClient } from "@/query-client";
import {
  ChangeRoleDialog,
  LeaveOrganizationDialog,
  RemoveMemberDialog,
  type RoleChange,
} from "./organization-settings-page";

const ORGANIZATION = "/settings/organization";

/**
 * ONE MEMBER'S PAGE, in the new design, opened from their row in the organization's People: their
 * address, their role with Save role where the person looking may give them another
 * (`assignableRoles`, the server's verdict), and Remove, or Leave for the person's own row, where
 * the membership can end (`removable`). Making somebody an owner, and stepping down, are asked about
 * first, as they are from today's Role menu. Today's design changes roles from the row itself, so
 * there this address goes back to the organization.
 */
export function MemberPage({ personId }: { personId: string }) {
  const redesign = useRedesignAnswer();
  const choices = useOrganizationChoices();
  const organization = choices?.organizations.find(
    (one) => one.id === choices.currentId,
  );
  // Decided on the server's answer, never before it is in (`useRedesignAnswer`).
  if (redesign === undefined) return null;
  if (!redesign) return <Navigate replace to={ORGANIZATION} />;
  if (!organization) return null;
  return <Member organization={organization} personId={personId} />;
}

function Member({
  organization,
  personId,
}: {
  organization: OrganizationSummary;
  personId: string;
}) {
  const read = useQuery(
    organizationMembersNamedQueryOptions(organization.id, [personId]),
  );
  const member = read.data?.find((one) => one.id === personId);
  const back = {
    label: "Organization",
    linkProps: { to: ORGANIZATION },
  } as const;

  if (read.isPending)
    return (
      <PageShell backButton={back} title="Member">
        {null}
      </PageShell>
    );
  if (read.error)
    return (
      <PageShell backButton={back} title="Member">
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(read.error)}
        </p>
      </PageShell>
    );
  if (!member)
    return (
      <PageShell backButton={back} title="Member">
        <PageEmpty icon={IconUserMinus} title="Not a member">
          This person isn't in {organization.name} anymore.
        </PageEmpty>
      </PageShell>
    );
  return (
    <PageShell backButton={back} title={personName(member)}>
      <MemberForm member={member} organization={organization} />
    </PageShell>
  );
}

function MemberForm({
  member,
  organization,
}: {
  member: OrganizationMemberSummary;
  organization: OrganizationSummary;
}) {
  const formId = useId();
  const navigate = useNavigate();
  const me = useQuery(currentUserQueryOptions()).data;
  const roles = givableRoles(member);
  const control = memberControl(member, {
    id: me?.id,
    role: organization.role,
  });
  const [role, setRole] = useState<string>(member.role);
  // The role the server now says, once a change is saved or made elsewhere.
  useEffect(() => setRole(member.role), [member.role]);
  const changeRole = useMutation(changeMemberRoleMutationOptions(queryClient));
  const [asking, setAsking] = useState<RoleChange | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const chosen = roles.find((one) => one === role);

  const save = () => {
    if (!chosen) return;
    changeRole.reset();
    const change: RoleChange = { member, role: chosen };
    if (roleChangeQuestion(member, chosen, me?.id)) {
      setAsking(change);
      setAskOpen(true);
      return;
    }
    changeRole.mutate({
      organizationId: organization.id,
      personId: member.id,
      role: chosen,
    });
  };

  const options = [member.role, ...roles];

  return (
    <>
      <PageSection>
        <p className="org-member-address" data-slot="page-intro">
          {member.email}
        </p>
        {roles.length > 0 ? (
          <form
            className="org-form"
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <Field>
              <FieldLabel htmlFor={`${formId}-role`}>Role</FieldLabel>
              <Select
                items={Object.fromEntries(
                  options.map((one) => [one, roleName(one)]),
                )}
                onValueChange={(value) => {
                  if (typeof value === "string") setRole(value);
                }}
                value={role}
              >
                <SelectTrigger className="w-full" id={`${formId}-role`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {options.map((one) => (
                    <SelectItem key={one} value={one}>
                      {roleName(one)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldDescription>
                An admin can rename the organization, invite people and remove
                members.
              </FieldDescription>
            </Field>
            {changeRole.error ? (
              <p className="text-destructive text-sm" role="alert">
                {failureSaid(changeRole.error)}
              </p>
            ) : null}
            <div className="org-actions">
              <Button disabled={!chosen || changeRole.isPending} type="submit">
                {changeRole.isPending ? "Saving…" : "Save role"}
              </Button>
            </div>
          </form>
        ) : (
          <p data-slot="page-intro">{roleName(member.role)}</p>
        )}
      </PageSection>
      {control ? (
        <PageSection>
          <div className="org-actions">
            {control === "leave" ? (
              <Button onClick={() => setLeaveOpen(true)} variant="outline">
                Leave organization
              </Button>
            ) : (
              <Button onClick={() => setRemoveOpen(true)} variant="outline">
                Remove from organization
              </Button>
            )}
          </div>
        </PageSection>
      ) : null}
      {asking ? (
        <ChangeRoleDialog
          change={asking}
          onOpenChange={setAskOpen}
          open={askOpen}
          organization={organization}
          viewerId={me?.id}
        />
      ) : null}
      <RemoveMemberDialog
        member={member}
        onOpenChange={setRemoveOpen}
        onRemoved={() => void navigate({ to: ORGANIZATION })}
        open={removeOpen}
        organization={organization}
      />
      <LeaveOrganizationDialog
        onOpenChange={setLeaveOpen}
        open={leaveOpen}
        organization={organization}
      />
    </>
  );
}
