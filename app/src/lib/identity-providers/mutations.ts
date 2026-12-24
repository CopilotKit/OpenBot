import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  createIdentityProvider,
  deleteIdentityProvider,
} from "@/lib/api/generated/identity-providers/identity-providers";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import {
  type IdentityProvider,
  type IdentityProviders,
  identityProviderKeys,
} from "./queries";

const FALLBACK = "Could not change that identity provider";

/**
 * The list as the server's answer changed it, at once, so the dialog closes and the row leaves when
 * the server has done it; then the list is read again behind the screen.
 */
function changedProviders(
  queryClient: QueryClient,
  change: (providers: IdentityProvider[]) => IdentityProvider[],
) {
  queryClient.setQueryData<IdentityProviders>(
    identityProviderKeys.list(),
    (list) =>
      list?.managedHere ? { ...list, providers: change(list.providers) } : list,
  );
  inBackground(
    queryClient.invalidateQueries({ queryKey: identityProviderKeys.all }),
  );
}

/**
 * What an administrator has to supply to register an identity provider.
 *
 * SAML wants the metadata XML their identity team gives them, which carries the entry point and the
 * signing certificate. OIDC wants an issuer and a client, because there is no equivalent document to
 * paste. Both want the domain, since that is what routes somebody to this provider rather than
 * another.
 */
export type IdentityProviderInput =
  | {
      protocol: "saml";
      providerId: string;
      domain: string;
      issuer: string;
      entryPoint: string;
      metadata: string;
    }
  | {
      protocol: "oidc";
      providerId: string;
      domain: string;
      issuer: string;
      clientId: string;
      clientSecret: string;
    };

export function registerIdentityProviderMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (
      input: IdentityProviderInput,
    ): Promise<IdentityProvider> => {
      const { providerId, ...rest } = input;
      const { id, deployment, ...provider } = (
        await createIdentityProvider(
          organizationId(),
          { id: providerId, ...rest },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        )
      ).identityProvider;
      return { providerId: id, ...provider, deployment: deployment === true };
    },
    onSuccess: (added) =>
      changedProviders(queryClient, (providers) => [
        ...providers.filter(
          (provider) => provider.providerId !== added.providerId,
        ),
        added,
      ]),
  });
}

/**
 * Remove one.
 *
 * The API's, not Better Auth's `delete-provider`, which refuses unless the person asking is the
 * one who registered it. That left a provider nobody could remove the moment the administrator who
 * set it up had left, which is exactly when somebody needs to.
 */
export function deleteIdentityProviderMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (providerId: string): Promise<void> => {
      await deleteIdentityProvider(
        organizationId(),
        providerId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      );
    },
    // It leaves the list once the server has removed it: until then people can still sign in with it.
    onSuccess: (_answer, removed) =>
      changedProviders(queryClient, (providers) =>
        providers.filter((provider) => provider.providerId !== removed),
      ),
  });
}
