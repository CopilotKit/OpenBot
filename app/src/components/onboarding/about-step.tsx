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
import { BusinessCard } from "./business-card";
import { Part, Reveal, Stage, useSequence } from "./stage";
import type { StepProps } from "./step-props";
import { TextEffect } from "./text-effect";

/**
 * About you: the person sees themselves on a business card, filled in as they type.
 *
 * - The name, filled in from the person's own unless it is still to be given or is their email.
 *   Saved on Continue, only when it changed. Required.
 * - The organization's name, in the team edition only. An owner or admin can change it, saved on
 *   Continue when it changed; anybody else sees it locked, with who they are joining.
 */
export function AboutStep({ next }: StepProps) {
  const me = useQuery(currentUserQueryOptions());
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const team = deployment.data?.edition !== "personal";
  const user = me.data ?? undefined;
  const editable = user?.role === "owner" || user?.role === "admin";

  const [knownName] = React.useState(() =>
    user && !user.needsName && user.name && user.name !== user.email
      ? user.name
      : "",
  );
  const [name, setName] = React.useState(knownName);

  const listed = useQuery({ ...ownOrganizationsQueryOptions(), enabled: team });
  const currentName = useCurrentOrganizationName();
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

  const { shown, next: then } = useSequence(4);
  return (
    <Stage>
      <div className="flex flex-col gap-8">
        <TextEffect
          as="h1"
          className="text-3xl font-semibold tracking-tight"
          onStarted={then}
          text="Tell us about yourself"
        />
        <Part shown={shown(1)}>
          <Reveal onShown={then}>
            <BusinessCard
              email={user?.email ?? ""}
              name={name}
              organization={team ? (organization ?? "") : undefined}
            />
          </Reveal>
        </Part>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready && !saving) void save();
          }}
        >
          <Part shown={shown(2)}>
            <Reveal after={400} onShown={then}>
              {/*
               * Two columns, as in the prototype: the name, then the organization. With no
               * organization (the personal edition) the name keeps its one column.
               */}
              <FieldGroup className="grid items-start gap-3 sm:grid-cols-2">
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
            </Reveal>
          </Part>
          <Part shown={shown(3)}>
            <Reveal className="flex flex-col gap-6">
              {failed ? (
                <p className="text-sm text-destructive" role="alert">
                  {failed}
                </p>
              ) : null}
              <div className="flex justify-end">
                <Button disabled={!ready || saving} type="submit">
                  Continue
                </Button>
              </div>
            </Reveal>
          </Part>
        </form>
      </div>
    </Stage>
  );
}
