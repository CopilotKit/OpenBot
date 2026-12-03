import type { PageCapability } from "@openbot/shared/artifacts/page-protocol";
import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  resetArtifactPagePermission,
  setArtifactPagePermission,
} from "@/lib/api/generated/artifact-pages/artifact-pages";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { type PagePermissions, pagePermissionKeys } from "./queries";

/**
 * Keep the person's answer when a page asked for a capability: allow or deny, and for apps the Bot
 * the page acts through. A plain function as well as a mutation factory, since the page's capability
 * host keeps the answer straight from the consent dialog, with no screen around it.
 */
export async function setPagePermission(variables: {
  artifactId: string;
  capability: PageCapability;
  decision: "allow" | "deny";
  botId?: string;
}): Promise<PagePermissions> {
  return setArtifactPagePermission(
    organizationId(),
    variables.artifactId,
    variables.capability,
    {
      decision: variables.decision,
      ...(variables.botId ? { botId: variables.botId } : {}),
    },
    { "Idempotency-Key": idempotencyKey() },
    { fallback: "Couldn't save your answer. Try again." },
  );
}

export function setPagePermissionMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: setPagePermission,
    onSuccess: (_answer, variables) =>
      queryClient.invalidateQueries({
        queryKey: pagePermissionKeys.artifact(variables.artifactId),
      }),
  });
}

/** Forget the answer, so the page asks again the next time it wants the capability. */
export function resetPagePermissionMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      artifactId: string;
      capability: PageCapability;
    }): Promise<void> =>
      resetArtifactPagePermission(
        organizationId(),
        variables.artifactId,
        variables.capability,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't change this page's permissions. Try again." },
      ),
    onSuccess: (_answer, variables) =>
      queryClient.invalidateQueries({
        queryKey: pagePermissionKeys.artifact(variables.artifactId),
      }),
  });
}
