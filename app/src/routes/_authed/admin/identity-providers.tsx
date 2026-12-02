import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { SignInSection } from "@/components/admin/controls/sign-in-section";
import { TeamPage } from "@/components/edition/for-a-team";
import { IconBuildingBank, IconPlus, IconTrash } from "@/components/icons";
import {
  PageAddButton,
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { deleteIdentityProviderMutationOptions } from "@/lib/identity-providers/mutations";
import { identityProviderListQueryOptions } from "@/lib/identity-providers/queries";
import { identityProviderWords } from "@/lib/identity-providers/words";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { ONLY_ORGANIZATION } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/identity-providers")({
  /*
   * On OpenBot by CopilotKit (`hostedSignIn`) people sign in with their CopilotKit account, so an
   * organization has no identity provider of its own to set up: an old link or bookmark lands on the
   * Admin overview, as Admin lists no such page there. Admin's route has already read the answer, so
   * this waits on nothing and the page never draws first.
   */
  beforeLoad: async ({ context }) => {
    const deployment = await context.queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined);
    if (deployment?.hostedSignIn)
      throw redirect({ to: "/admin", replace: true });
  },
  component: IdentityProvidersPageInEveryEdition,
});

/** Adding one is a screen of its own, `identity-providers_.new.tsx`. */
const NEW_PROVIDER = { to: "/admin/identity-providers/new" } as const;

function IdentityProvidersPage() {
  const organization = useCurrentOrganizationId();
  // Outside `default`, an organization's providers are its own: they apply to its members.
  const organizationOnly =
    organization !== undefined && organization !== ONLY_ORGANIZATION;
  // A hosted OpenBot: people also sign in with their OpenBot by CopilotKit account, set in no environment of theirs.
  const hosted =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.hostedSignIn === true;
  const words = identityProviderWords(organizationOnly, hosted);
  const providers = useQuery(identityProviderListQueryOptions());
  const remove = useMutation(
    deleteIdentityProviderMutationOptions(queryClient),
  );
  // A removal failure belongs on the page. A registration failure shows on the Add page instead.
  const failure = remove.error;

  /*
   * Not this organization's: an admin of an organization that does not run OpenBot reads why, and
   * is offered nothing to press. Sign-in is to OpenBot as a whole, so its providers, requiring SSO
   * and directory provisioning are kept by the admins who run it (lib/identity-providers/queries.ts).
   */
  if (providers.data?.managedHere === false)
    return (
      <PageShell
        description="People sign in to OpenBot as a whole, before they pick an organization."
        title="Identity providers"
      >
        <PageEmpty icon={IconBuildingBank} title="Set up for all of OpenBot">
          Identity providers and SSO apply to everyone who signs in here, not to
          one organization. Ask whoever runs OpenBot to add or change one.
        </PageEmpty>
      </PageShell>
    );
  const listed = providers.data?.managedHere ? providers.data.providers : [];
  // This organization's own, to register and remove; and, outside `default`, the deployment's, which count here too.
  const registered = listed.filter((provider) => !provider.deployment);
  const deploymentWide = listed.filter((provider) => provider.deployment);

  return (
    <PageShell
      action={
        // Offered once the server has said the providers are this organization's to change.
        providers.data?.managedHere ? (
          <PageAddButton link={NEW_PROVIDER}>Add a provider</PageAddButton>
        ) : undefined
      }
      description={words.description}
      title="Identity providers"
    >
      <PageSection description={words.registeredDescription} title="Registered">
        {failure ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failureSaid(failure)}
          </p>
        ) : null}
        {providers.isPending ? null : providers.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(
              providers.error,
              "Couldn't load identity providers. Try again in a moment.",
            )}
          </p>
        ) : registered.length === 0 ? (
          <PageEmpty
            action={
              <Button
                render={(props) => <Link {...props} {...NEW_PROVIDER} />}
                size="sm"
                variant="outline"
              >
                <IconPlus />
                Add a provider
              </Button>
            }
            icon={IconBuildingBank}
            title="No identity providers yet"
          >
            Use the metadata from your identity team.
          </PageEmpty>
        ) : (
          <PageRows>
            {registered.map((provider, index) => (
              <StaggerItem index={index} key={provider.providerId}>
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{provider.providerId}</ItemTitle>
                    <ItemDescription>
                      {provider.protocol.toUpperCase()} · {provider.domain} ·{" "}
                      {provider.issuer}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(provider.providerId)}
                      size="sm"
                      variant="destructive"
                    >
                      <IconTrash />
                      Remove
                    </Button>
                  </ItemActions>
                </Item>
                {index !== registered.length - 1 && <Separator />}
              </StaggerItem>
            ))}
          </PageRows>
        )}
      </PageSection>
      {/*
       * Read-only: set up for everybody who signs in to OpenBot, they count for this organization's Require SSO as its
       * own do, and only whoever runs OpenBot changes them.
       */}
      {deploymentWide.length > 0 ? (
        <PageSection
          description={
            /*
             * Only while the organization has none of its own: once it has, only those count for its Require SSO.
             * On a hosted OpenBot whoever runs it is OpenBot by CopilotKit, whom an organization admin has no way
             * to ask, so the sentence stops at what is true.
             */
            registered.length > 0
              ? hosted
                ? "Set up for everyone who signs in to OpenBot. This organization has its own, so only those count for its Require SSO."
                : "Set up for everyone who signs in to OpenBot. This organization has its own, so only those count for its Require SSO. Ask whoever runs OpenBot to change one of these."
              : hosted
                ? "Set up for everyone who signs in to OpenBot. They count for this organization too."
                : "Set up for everyone who signs in to OpenBot. They count for this organization too. Ask whoever runs OpenBot to change one."
          }
          title="For all of OpenBot"
        >
          <PageRows>
            {deploymentWide.map((provider, index) => (
              <StaggerItem index={index} key={provider.providerId}>
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{provider.providerId}</ItemTitle>
                    <ItemDescription>
                      {provider.protocol.toUpperCase()} · {provider.domain} ·{" "}
                      {provider.issuer}
                    </ItemDescription>
                  </ItemContent>
                  {registered.length > 0 ? (
                    // Read-only: a value, not a control.
                    <ItemActions>
                      <span className="text-right text-muted-foreground text-xs">
                        Not used for this organization's rule
                      </span>
                    </ItemActions>
                  ) : null}
                </Item>
                {index !== deploymentWide.length - 1 && <Separator />}
              </StaggerItem>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
      {/* Requiring SSO is the deployment's too: drawn once the server has answered for the providers. */}
      {providers.isPending ? null : (
        <SignInSection organizationOnly={organizationOnly} />
      )}
    </PageShell>
  );
}

/** The personal edition shows this page's title, and that it applies to a team. */
function IdentityProvidersPageInEveryEdition() {
  return (
    <TeamPage
      description="Configure your company’s SAML or OpenID Connect provider. Email domains determine which provider people use to sign in."
      more="Here, nobody signs in."
      title="Identity providers"
    >
      <IdentityProvidersPage />
    </TeamPage>
  );
}
