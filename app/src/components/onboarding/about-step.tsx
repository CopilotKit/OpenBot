import { useMutation, useQuery } from "@tanstack/react-query";
import * as React from "react";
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
import { trackOnboarding } from "@/lib/onboarding/telemetry";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import {
  chosenName,
  nameToStore,
  organizationLabel,
} from "@/lib/organizations/label";
import { renameOrganizationMutationOptions } from "@/lib/organizations/mutations";
import {
  ownOrganizationsQueryOptions,
  useCurrentOrganizationToRename,
} from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { useSetup } from "./setup-context";
import { Stage } from "./stage";
import {
  StepActions,
  StepBack,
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
 *   Continue when it changed; anybody else sees it locked, with who they are joining. The person's
 *   own organization is "Personal" as every screen shows it: its box is empty until they name it,
 *   and a name they give shows beside the word ("Personal · Acme").
 */
export function AboutStep({ next, back }: StepProps) {
  const setup = useSetup();
  const me = useQuery(currentUserQueryOptions());
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const team = deployment.data?.edition !== "personal";
  const user = me.data ?? undefined;
  const role = user?.role;
  const editable = role === "owner" || role === "admin";

  const knownName =
    user && !user.needsName && user.name && user.name !== user.email
      ? user.name
      : "";
  const [name, setName] = React.useState(knownName);

  const listed = useQuery({ ...ownOrganizationsQueryOptions(), enabled: team });
  /*
   * The box holds what the person chose for the organization (`chosenName`): for their own one,
   * empty while it has the name it was given, which every screen calls "Personal". What the card
   * shows beside it is what every screen will show once it is saved (`organizationLabel`), so the
   * name here never reads differently from the next step on (found on staging, 1 Jan 2027).
   */
  const current = useCurrentOrganizationToRename();
  const own = current?.personal === true;
  const currentName = current ? chosenName(current) : undefined;
  const currentId = useCurrentOrganizationId() ?? listed.data?.currentId;
  const [organization, setOrganization] = React.useState<string>();
  React.useEffect(() => {
    if (organization === undefined && currentName !== undefined)
      setOrganization(currentName);
  }, [organization, currentName]);
  const shownOrganization =
    organization === undefined
      ? undefined
      : own
        ? organizationLabel({ personal: true, name: organization })
        : organization;

  const saveName = useMutation(updateProfileNameMutationOptions(queryClient));
  const rename = useMutation(renameOrganizationMutationOptions(queryClient));
  const [failed, setFailed] = React.useState<string | null>(null);
  const saving = saveName.isPending || rename.isPending;

  const typedName = name.trim();
  const typedOrganization = organization?.trim() ?? "";
  // The person's own organization may stay unnamed: it is "Personal" then.
  const ready =
    typedName !== "" && (!team || !editable || own || typedOrganization !== "");

  const save = async () => {
    setFailed(null);
    // Whether each was changed, for onboarding's analytics: never the name itself.
    const nameChanged = typedName !== knownName;
    const stored =
      team && editable && currentId && current
        ? nameToStore(current, typedOrganization)
        : undefined;
    const renamed = stored !== undefined;
    try {
      if (nameChanged) await saveName.mutateAsync(typedName);
      if (stored !== undefined && currentId) {
        await rename.mutateAsync({
          organizationId: currentId,
          name: stored,
        });
      }
      void trackOnboarding("about", "saved", {
        nameChanged,
        organizationRenamed: renamed,
      });
      next();
    } catch (error) {
      void trackOnboarding("about", "failed", { reason: "save_failed" });
      setFailed(failureOf(error, "Couldn't save that. Try again.").message);
    }
  };

  return (
    <Stage
      identity={{ name, organization: team ? shownOrganization : undefined }}
      panel={
        <WorkspacePreview
          identity={{
            name,
            organization: team ? shownOrganization : undefined,
            avatarUrl: user?.image,
          }}
          rows={setup?.rows}
        />
      }
    >
      <div className="flex flex-col gap-6">
        <StepHeading
          lead={
            !team
              ? "Choose the name your Bots will use."
              : editable
                ? undefined
                : "Choose the name your Bots will use in this organization."
          }
          title="What should we call you?"
        />
        <form
          className="contents"
          id="onboarding-about"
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
                    {...(own ? { placeholder: "Personal" } : {})}
                    readOnly={!editable}
                    required={editable && !own}
                    value={organization ?? ""}
                  />
                  {!editable && shownOrganization ? (
                    <FieldDescription>
                      You're joining {shownOrganization}.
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
            {/* Tied to the form by its id: in the new design's frame it is drawn in the footer. */}
            <StepContinue
              disabled={!ready || saving}
              form="onboarding-about"
              type="submit"
            >
              Continue
            </StepContinue>
            {back && <StepBack onClick={back} />}
          </StepActions>
        </form>
      </div>
    </Stage>
  );
}
