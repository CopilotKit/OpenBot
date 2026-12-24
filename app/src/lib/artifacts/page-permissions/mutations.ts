import type { PageCapability } from "@openbot/shared/artifacts/page-protocol";
import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  resetArtifactPagePermission,
  setArtifactPagePermission,
} from "@/lib/api/generated/artifact-pages/artifact-pages";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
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

/**
 * The answer is every capability's state as the server now holds it, so it goes into the cache as
 * it is, and the read runs again behind the screen.
 */
export function setPagePermissionMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: setPagePermission,
    onSuccess: (answer, variables) => {
      const queryKey = pagePermissionKeys.artifact(variables.artifactId);
      queryClient.setQueryData<PagePermissions>(queryKey, answer);
      inBackground(queryClient.invalidateQueries({ queryKey }));
    },
  });
}

/**
 * Forget the answer, so the page asks again the next time it wants the capability. Forgotten once
 * the server says so: until then the answer still holds, and its row still says it.
 */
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
    onSuccess: (_answer, variables) => {
      const queryKey = pagePermissionKeys.artifact(variables.artifactId);
      queryClient.setQueryData<PagePermissions>(
        queryKey,
        (permissions) =>
          permissions && {
            ...permissions,
            [variables.capability]: {
              ...permissions[variables.capability],
              decision: null,
              botId: null,
              botName: null,
            },
          },
      );
      inBackground(queryClient.invalidateQueries({ queryKey }));
    },
  });
}
