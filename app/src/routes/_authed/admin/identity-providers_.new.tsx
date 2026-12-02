import { useMutation, useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  Link,
  redirect,
  useNavigate,
} from "@tanstack/react-router";
import { useState } from "react";
import { TeamPage } from "@/components/edition/for-a-team";
import { PageCard, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  type IdentityProviderInput,
  registerIdentityProviderMutationOptions,
} from "@/lib/identity-providers/mutations";
import { identityProviderWords } from "@/lib/identity-providers/words";
import { failureSaid } from "@/lib/load-failure";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { ONLY_ORGANIZATION } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/identity-providers_/new")({
  /*
   * As the list's own guard (`identity-providers.tsx`): on OpenBot by CopilotKit (`hostedSignIn`) an
   * organization has no identity provider of its own to add, so an old link lands on the Admin overview.
   */
  beforeLoad: async ({ context }) => {
    const deployment = await context.queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined);
    if (deployment?.hostedSignIn)
      throw redirect({ to: "/admin", replace: true });
  },
  component: NewIdentityProviderPageInEveryEdition,
});

const LIST = { to: "/admin/identity-providers" } as const;
const BACK = { label: "Identity providers", linkProps: LIST };
const TITLE = "Add identity provider";

const EMPTY = {
  protocol: "saml" as "saml" | "oidc",
  providerId: "",
  domain: "",
  issuer: "",
  entryPoint: "",
  metadata: "",
  clientId: "",
  clientSecret: "",
};

/**
 * Adding an identity provider, on a screen of its own rather than in a dialog over the list.
 *
 * The form takes five or six fields, one of them a whole metadata file, so it gets a page's room, a
 * back button and an address that can be linked to (`openbot-screen-layout`, Procedure 5). The fields,
 * the browser's own checks on them and the write are the ones the dialog had.
 */
function NewIdentityProviderPage() {
  const organization = useCurrentOrganizationId();
  // Outside `default`, an organization's providers are its own: they apply to its members.
  const organizationOnly =
    organization !== undefined && organization !== ONLY_ORGANIZATION;
  const hosted =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.hostedSignIn === true;
  const words = identityProviderWords(organizationOnly, hosted);
  const navigate = useNavigate();
  const register = useMutation(
    registerIdentityProviderMutationOptions(queryClient),
  );
  const [draft, setDraft] = useState(EMPTY);

  function submit(submission: React.FormEvent) {
    submission.preventDefault();
    const input: IdentityProviderInput =
      draft.protocol === "saml"
        ? {
            protocol: "saml",
            providerId: draft.providerId,
            domain: draft.domain,
            issuer: draft.issuer,
            entryPoint: draft.entryPoint,
            metadata: draft.metadata,
          }
        : {
            protocol: "oidc",
            providerId: draft.providerId,
            domain: draft.domain,
            issuer: draft.issuer,
            clientId: draft.clientId,
            clientSecret: draft.clientSecret,
          };

    register.mutate(input, { onSuccess: () => navigate(LIST) });
  }

  return (
    <PageShell
      backButton={BACK}
      description={
        organizationOnly
          ? "Register a SAML or OpenID Connect provider for this organization. Once it’s saved, members with an address at its email domain sign in through it."
          : "Register a SAML or OpenID Connect provider. Once it’s saved, anybody with an address at its email domain signs in through it."
      }
      title={TITLE}
    >
      <form onSubmit={submit}>
        <PageCard
          footer={
            <>
              <Button
                render={(props) => <Link {...props} {...LIST} />}
                variant="outline"
              >
                Cancel
              </Button>
              <Button disabled={register.isPending} type="submit">
                {register.isPending ? "Adding…" : "Add provider"}
              </Button>
            </>
          }
        >
          <FieldGroup>
            <FieldSet>
              <FieldLegend variant="label">Protocol</FieldLegend>
              <div className="flex gap-2">
                {(["saml", "oidc"] as const).map((protocol) => (
                  <Button
                    aria-pressed={draft.protocol === protocol}
                    key={protocol}
                    onClick={() => setDraft({ ...draft, protocol })}
                    size="sm"
                    type="button"
                    variant={
                      draft.protocol === protocol ? "default" : "outline"
                    }
                  >
                    {protocol.toUpperCase()}
                  </Button>
                ))}
              </div>
            </FieldSet>

            <Field>
              <FieldLabel htmlFor="providerId">Name</FieldLabel>
              <Input
                id="providerId"
                onChange={(event) =>
                  setDraft({ ...draft, providerId: event.target.value })
                }
                placeholder="acme-okta"
                required
                value={draft.providerId}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="domain">Email domain</FieldLabel>
              {/* Said out loud because it is the field that decides who this applies to. */}
              <FieldDescription>{words.domainHelp}</FieldDescription>
              <Input
                id="domain"
                onChange={(event) =>
                  setDraft({ ...draft, domain: event.target.value })
                }
                placeholder="acme.com"
                required
                value={draft.domain}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="issuer">Issuer</FieldLabel>
              <Input
                id="issuer"
                onChange={(event) =>
                  setDraft({ ...draft, issuer: event.target.value })
                }
                placeholder="https://acme.okta.com"
                required
                type="url"
                value={draft.issuer}
              />
            </Field>

            {draft.protocol === "saml" ? (
              <>
                <Field>
                  <FieldLabel htmlFor="entryPoint">Sign-on URL</FieldLabel>
                  <Input
                    id="entryPoint"
                    onChange={(event) =>
                      setDraft({ ...draft, entryPoint: event.target.value })
                    }
                    placeholder="https://acme.okta.com/app/.../sso/saml"
                    required
                    type="url"
                    value={draft.entryPoint}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="metadata">Metadata XML</FieldLabel>
                  <FieldDescription>
                    The file from your identity team. It includes the signing
                    certificate.
                  </FieldDescription>
                  <Textarea
                    className="font-mono text-xs"
                    id="metadata"
                    onChange={(event) =>
                      setDraft({ ...draft, metadata: event.target.value })
                    }
                    placeholder="<EntityDescriptor …>"
                    required
                    rows={6}
                    value={draft.metadata}
                  />
                </Field>
              </>
            ) : (
              <>
                <Field>
                  <FieldLabel htmlFor="clientId">Client ID</FieldLabel>
                  <Input
                    id="clientId"
                    onChange={(event) =>
                      setDraft({ ...draft, clientId: event.target.value })
                    }
                    required
                    value={draft.clientId}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="clientSecret">Client secret</FieldLabel>
                  <Input
                    id="clientSecret"
                    onChange={(event) =>
                      setDraft({ ...draft, clientSecret: event.target.value })
                    }
                    required
                    type="password"
                    value={draft.clientSecret}
                  />
                </Field>
              </>
            )}
          </FieldGroup>
          {/*
           * A registration refused by the identity provider or by Better Auth leaves the form as it was,
           * which reads as the button not working without this line.
           */}
          {register.error ? (
            <p className="mt-5 text-destructive text-sm" role="alert">
              {failureSaid(register.error)}
            </p>
          ) : null}
        </PageCard>
      </form>
    </PageShell>
  );
}

/** The personal edition shows this page's title, and that it applies to a team. */
function NewIdentityProviderPageInEveryEdition() {
  return (
    <TeamPage
      backButton={BACK}
      description="Register your company’s SAML or OpenID Connect provider."
      more="Here, nobody signs in."
      title={TITLE}
    >
      <NewIdentityProviderPage />
    </TeamPage>
  );
}
