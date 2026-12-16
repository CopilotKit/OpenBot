import { useMutation, useQuery } from "@tanstack/react-query";
import * as React from "react";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { updateProfileNameMutationOptions } from "@/lib/auth/mutations";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { failureOf } from "@/lib/load-failure";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { renameOrganizationMutationOptions } from "@/lib/organizations/mutations";
import {
  ownOrganizationsQueryOptions,
  useCurrentOrganizationName,
} from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { useSetup } from "./setup-context";
import { Stage } from "./stage";
import {
  StepActions,
  StepContinue,
  StepHeading,
  StepReveal,
} from "./step-content";
import type { StepProps } from "./step-props";
import { WorkspacePreview } from "./workspace-preview";

/**
 * About you: draft changes are visible in the workspace preview.
 *
 * - The name, filled in from the person's own unless it is still to be given or is their email.
 *   Saved on Continue, only when it changed. Required.
 * - The organization's name, in the team edition only. An owner or admin can change it, saved on
 *   Continue when it changed; anybody else sees it locked, with who they are joining.
 */
export function AboutStep({ next, back }: StepProps) {
  const setup = useSetup();
  const me = useQuery(currentUserQueryOptions());
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const simulated = setup?.simulatedEdition;
  const team = (simulated?.edition ?? deployment.data?.edition) !== "personal";
  const user = me.data ?? undefined;
  const role = simulated?.role ?? user?.role;
  const editable = role === "owner" || role === "admin";

  const knownName =
    user && !user.needsName && user.name && user.name !== user.email
      ? user.name
      : "";
  const [name, setName] = React.useState(knownName);

  const listed = useQuery({ ...ownOrganizationsQueryOptions(), enabled: team });
  const serverName = useCurrentOrganizationName();
  const currentName =
    serverName ?? (simulated && team ? "Example organization" : undefined);
  const currentId = useCurrentOrganizationId() ?? listed.data?.currentId;
  const [organization, setOrganization] = React.useState<string>();
  React.useEffect(() => {
    if (organization === undefined && currentName !== undefined)
      setOrganization(currentName);
  }, [organization, currentName]);

  const saveName = useMutation(updateProfileNameMutationOptions(queryClient));
  const rename = useMutation(renameOrganizationMutationOptions(queryClient));
  const [failed, setFailed] = React.useState<string | null>(null);
  const saving = saveName.isPending || rename.isPending;

  const typedName = name.trim();
  const typedOrganization = organization?.trim() ?? "";
  const ready =
    typedName !== "" && (!team || !editable || typedOrganization !== "");

  const save = async () => {
    setFailed(null);
    try {
      if (typedName !== knownName) await saveName.mutateAsync(typedName);
      if (
        team &&
        editable &&
        currentId &&
        currentName !== undefined &&
        typedOrganization !== currentName
      ) {
        await rename.mutateAsync({
          organizationId: currentId,
          name: typedOrganization,
        });
      }
      next();
    } catch (error) {
      setFailed(failureOf(error, "Couldn't save that. Try again.").message);
    }
  };

  return (
    <Stage
      panel={
        <WorkspacePreview
          identity={{ name, organization: team ? organization : undefined }}
          rows={setup?.rows}
        />
      }
    >
      <div className="flex flex-col gap-6">
        <StepHeading
          lead={
            team
              ? editable
                ? "This is your organization in OpenBot. You can invite people later."
                : "Add your name to the organization you're joining."
              : "Choose the name your Bots will use."
          }
          title="Tell us about yourself"
        />
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready && !saving) void save();
          }}
        >
          {/*
           * Two columns, as in the prototype: the name, then the organization. With no
           * organization (the personal edition) the name keeps its one column.
           */}
          <StepReveal delay={0.12}>
            <FieldGroup
              className={
                team
                  ? "grid items-start gap-3 sm:grid-cols-2"
                  : "grid items-start gap-3"
              }
            >
              <Field>
                <FieldLabel htmlFor="onboarding-name">Your name</FieldLabel>
                <Input
                  autoComplete="name"
                  id="onboarding-name"
                  onChange={(event) => setName(event.target.value)}
                  required
                  value={name}
                />
              </Field>
              {team ? (
                <Field>
                  <FieldLabel htmlFor="onboarding-organization">
                    Organization
                  </FieldLabel>
                  <Input
                    autoComplete="organization"
                    id="onboarding-organization"
                    onChange={(event) => setOrganization(event.target.value)}
                    readOnly={!editable}
                    required={editable}
                    value={organization ?? ""}
                  />
                  {!editable && organization ? (
                    <FieldDescription>
                      You're joining {organization}.
                    </FieldDescription>
                  ) : null}
                </Field>
              ) : null}
            </FieldGroup>
          </StepReveal>

          {failed ? (
            <p className="text-sm text-destructive" role="alert">
              {failed}
            </p>
          ) : null}
          <StepActions>
            <StepContinue disabled={!ready || saving} type="submit">
              Continue
            </StepContinue>
            {back && (
              <Button onClick={back} type="button" variant="ghost">
                Back
              </Button>
            )}
          </StepActions>
        </form>
      </div>
    </Stage>
  );
}
