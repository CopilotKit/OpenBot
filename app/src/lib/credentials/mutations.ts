import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  createCredential,
  revokeCredential,
} from "@/lib/api/generated/credentials/credentials";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { type CredentialStatus, credentialKeys } from "./queries";

const FALLBACK = "Credential operation failed";

export type CredentialInput = {
  kind: "model" | "connector";
  provider: string;
  /** Left out of a model key, which the server files under the name the Bots read. */
  keyId?: string;
  metadata: Record<string, string>;
  /** Write-only: the server never sends it back. */
  secret: string;
};

/**
 * One credential as the server just answered it, on the vault's list (oldest first, so a new one
 * last), so the list a save or a revoke leads to draws it at once. The refetch that follows
 * (`inBackground`) brings in whatever else the server changed, such as a model key it filed anew.
 */
function putCredential(queryClient: QueryClient, credential: CredentialStatus) {
  queryClient.setQueryData<CredentialStatus[]>(credentialKeys.list(), (list) =>
    !list
      ? list
      : list.some((each) => each.id === credential.id)
        ? list.map((each) => (each.id === credential.id ? credential : each))
        : [...list, credential],
  );
}

export function createCredentialMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (input: CredentialInput) =>
      createCredential(
        organizationId(),
        input,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: (credential) => {
      putCredential(queryClient, credential);
      inBackground(
        queryClient.invalidateQueries({ queryKey: credentialKeys.all }),
      );
    },
  });
}

export function revokeCredentialMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (credentialId: string) =>
      revokeCredential(
        organizationId(),
        credentialId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: (credential) => {
      putCredential(queryClient, credential);
      inBackground(
        queryClient.invalidateQueries({ queryKey: credentialKeys.all }),
      );
    },
  });
}

/**
 * Store an MCP server's token and hand back the credential id.
 *
 * A plain function rather than a factory, because it is a step inside another write rather than a
 * write somebody asked for: a plugin server record keeps only the credential id, so the token has to
 * become a credential before the server can be created. Returns `undefined` for an empty token,
 * which is how a server with no auth is added.
 *
 * The token goes one way. What a later read returns is that a credential exists, never its value.
 */
export async function storeMcpToken(
  serverId: string,
  token?: string,
): Promise<string | undefined> {
  if (!token?.trim()) return undefined;
  const credential = await createCredential(
    organizationId(),
    {
      kind: "mcp",
      provider: serverId,
      keyId: `mcp-${serverId}`,
      secret: token.trim(),
      metadata: { server: serverId },
    },
    { "Idempotency-Key": idempotencyKey() },
    { fallback: "The token could not be stored." },
  );
  return credential.id;
}
